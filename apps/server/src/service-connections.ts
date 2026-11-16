/**
 * Connecting a service from the chat card. Every connection is global (all
 * workspaces) and lives in the encrypted managed-MCP vault; a key typed in the
 * card goes straight there and is never returned, logged or sent to the agent.
 * Only a person's click reaches `connect`: the route needs a UI client token
 * with collaborator scope and no agent tool calls it.
 */
import {
  SERVICE_CONNECTIONS_CHANGED_EVENT,
  serviceConnectRequestSchema,
  type ReviewedService,
  type ServiceConnectRequest,
  type ServiceConnectResult,
  type ServiceConnectionSummary,
  type ServiceConnectionsChangedProperties,
} from "@harness/types/service-connection";

import { recordGlobalAudit } from "./audit.js";
import { BBFF_CALENDAR_MCP_NAME } from "./bbff-mcp-gateway.js";
import { allowServiceHosts, revokeServiceHosts } from "./egress-policy.js";
import { ApiError } from "./errors.js";
import {
  completeLocalManagedMcpAuthorization,
  createLocalManagedMcpConnection,
  deleteLocalManagedMcp,
  listLocalManagedMcpConnectionsSafe,
  localManagedMcpAuthorizationTarget,
  startLocalManagedMcpAuthorization,
  type ManagedServiceMetadata,
} from "./local-managed-mcp.js";
import {
  ENGINE_GLOBAL_RUNTIME_CONFIG_ID,
  readGlobalRuntimeMcpConfig,
  runtimeMcpMap,
  writeGlobalRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import { publishServerEvent } from "./server-events.js";
import { loopbackFetch } from "./server-fetch.js";
import { reviewedServices } from "./service-catalog.js";
import type { ServerConfig } from "./types.js";
import { validateUserMcpName } from "./validators.js";

const CONNECTION_FAILED_MESSAGE = "BBFF Desktop could not connect to this service. Check the details and try again.";
const FOLLOW_UP_DEADLINE_MS = 10_000;
const SAFE_API_KEY = /^[^\s\u0000-\u001f\u007f]+$/;

type RemoteKind = ManagedServiceMetadata["kind"];
type LocalProgram = Extract<ReviewedService, { kind: "local-program" }>;

type TrustedService = {
  name: string;
  url: string;
  kind: RemoteKind;
  metadata: ManagedServiceMetadata;
};

type Origin = { workspaceId: string; sourceSessionId: string };

export type ServiceConnectionsDependencies = {
  config: ServerConfig;
  /** Adds the connection to the engine of every local workspace and refreshes the engine config file. */
  registerEverywhere: (name: string) => Promise<void>;
  /** Drops the connection from every local workspace engine and refreshes the engine config file. */
  unregisterEverywhere: (name: string) => Promise<void>;
  warn: (message: string) => void;
  catalog?: readonly ReviewedService[];
};

export type ServiceConnections = {
  connect: (body: unknown) => Promise<ServiceConnectResult>;
  completeAuthorization: (state: string, code: string, issuer: string | undefined) => Promise<string>;
  list: () => Promise<ServiceConnectionSummary[]>;
  disconnect: (name: string) => Promise<void>;
};

function localProgramsOf(catalog: readonly ReviewedService[]): LocalProgram[] {
  return catalog.filter((service): service is LocalProgram => service.kind === "local-program");
}

async function isLocalProgramConnected(config: ServerConfig, program: LocalProgram): Promise<boolean> {
  return (await readGlobalRuntimeMcpConfig(config, program.id))?.type === "local";
}

/** At startup, allows the reviewed hosts of every local program that is still connected. */
export async function restoreLocalProgramHosts(
  config: ServerConfig,
  catalog: readonly ReviewedService[] = reviewedServices,
): Promise<void> {
  for (const program of localProgramsOf(catalog)) {
    if (await isLocalProgramConnected(config, program)) allowServiceHosts(program.id, program.hosts);
  }
}

function isRemoteKind(kind: string): kind is RemoteKind {
  return kind === "remote-oauth" || kind === "remote-key" || kind === "remote-none";
}

function hostOf(url: string): string {
  return new URL(url).hostname.toLowerCase();
}

function notAllowed(message: string): ApiError {
  return new ApiError(400, "service_not_allowed", message);
}

function readableName(text: string): string {
  return text.replace(/[^\p{L}\p{N} ._()-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) || "The service";
}

export function createServiceConnections(deps: ServiceConnectionsDependencies): ServiceConnections {
  const { config } = deps;
  const catalog = deps.catalog ?? reviewedServices;
  const origins = new Map<string, Origin>();

  const notify = (name: string, status: ServiceConnectionsChangedProperties["status"]) =>
    publishServerEvent({ type: SERVICE_CONNECTIONS_CHANGED_EVENT, properties: { name, status } });

  async function followUp(origin: Origin | undefined, text: string): Promise<void> {
    if (!origin) return;
    try {
      const response = await loopbackFetch(
        `http://127.0.0.1:${config.port}/workspace/${encodeURIComponent(origin.workspaceId)}/opencode/session/${encodeURIComponent(origin.sourceSessionId)}/prompt_async`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ parts: [{ type: "text", synthetic: true, text }] }),
          signal: AbortSignal.timeout(FOLLOW_UP_DEADLINE_MS),
        },
      );
      if (!response.ok) deps.warn(`The chat was not told about a connected service (engine answered ${response.status}).`);
    } catch (error) {
      deps.warn(`The chat was not told about a connected service: ${error instanceof Error ? error.message : "unknown error"}.`);
    }
  }

  function originOf(workspaceId: string | undefined, sourceSessionId: string | null | undefined): Origin | undefined {
    if (!workspaceId || !sourceSessionId) return undefined;
    if (!config.workspaces.some((workspace) => workspace.id === workspaceId)) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found");
    }
    return { workspaceId, sourceSessionId };
  }

  function trustedService(candidate: ServiceConnectRequest["candidate"]): TrustedService {
    if (candidate.source === "reviewed") {
      const entry = catalog.find((service) => service.id === candidate.catalogId);
      if (!entry) throw notAllowed("That service is not in the reviewed list.");
      if (entry.kind === "local-program" || entry.kind === "browser-fallback") throw notAllowed("That kind of service cannot be connected here.");
      return {
        name: entry.id,
        url: entry.url,
        kind: entry.kind,
        metadata: {
          displayName: entry.name,
          kind: entry.kind,
          reviewed: true,
          catalogId: entry.id,
          ...(entry.icon ? { icon: entry.icon } : {}),
          hosts: [...new Set([hostOf(entry.url), ...entry.hosts])].sort(),
        },
      };
    }
    if (!isRemoteKind(candidate.kind) || !candidate.url) {
      throw notAllowed("Only a service that runs on the internet can be connected from a search result or a link.");
    }
    return {
      name: candidate.connectionName,
      url: candidate.url,
      kind: candidate.kind,
      metadata: {
        displayName: readableName(candidate.name),
        kind: candidate.kind,
        reviewed: false,
        ...(candidate.icon ? { icon: candidate.icon } : {}),
        hosts: [hostOf(candidate.url)],
      },
    };
  }

  async function discard(name: string, registered: boolean): Promise<void> {
    origins.delete(name);
    await deleteLocalManagedMcp(config, ENGINE_GLOBAL_RUNTIME_CONFIG_ID, name).catch(() => undefined);
    if (registered) await deps.unregisterEverywhere(name).catch(() => undefined);
  }

  async function existingServiceConnection(name: string) {
    const { connections } = await listLocalManagedMcpConnectionsSafe(config, ENGINE_GLOBAL_RUNTIME_CONFIG_ID);
    return connections.find((connection) => connection.name === name);
  }

  async function claimName(name: string): Promise<void> {
    validateUserMcpName(name);
    if (name === BBFF_CALENDAR_MCP_NAME) throw new ApiError(409, "reserved_mcp_name", `${name} is reserved for BBFF`);
    const existing = await existingServiceConnection(name);
    if (existing?.service && existing.status !== "connected") {
      await discard(name, true);
      return;
    }
    if (existing || await readGlobalRuntimeMcpConfig(config, name)) {
      throw new ApiError(409, "service_name_in_use", `A connection named ${name} already exists`);
    }
  }

  async function activate(name: string, origin: Origin | undefined): Promise<void> {
    const connection = await existingServiceConnection(name);
    const service = connection?.service;
    if (!service) throw new ApiError(404, "service_not_found", "That connection does not exist");
    try {
      allowServiceHosts(name, service.hosts);
      await deps.registerEverywhere(name);
    } catch (error) {
      await discard(name, true);
      notify(name, "failed");
      throw error;
    }
    recordGlobalAudit({
      kind: "service.connected",
      actor: "user",
      subject: name,
      detail: { kind: service.kind, reviewed: service.reviewed, hosts: service.hosts.join(",") },
    });
    notify(name, "connected");
    await followUp(origin, `${readableName(service.displayName)} is now connected and its tools are available. Continue the person's earlier request.`);
  }

  async function connectRemote(
    trusted: TrustedService,
    apiKey: string | undefined,
    origin: Origin | undefined,
  ): Promise<ServiceConnectResult> {
    const { name, kind } = trusted;
    if (kind === "remote-key") {
      if (!apiKey || !SAFE_API_KEY.test(apiKey)) throw new ApiError(400, "invalid_payload", "A key is required for this service");
    } else if (apiKey !== undefined) {
      throw new ApiError(400, "invalid_payload", "This service does not take a key");
    }
    await claimName(name);
    await createLocalManagedMcpConnection(config, {
      workspaceId: ENGINE_GLOBAL_RUNTIME_CONFIG_ID,
      name,
      serverUrl: trusted.url,
      oauth: {},
      ...(kind === "remote-key" && apiKey ? { auth: { kind: "api-key", apiKey } } : {}),
      ...(kind === "remote-none" ? { auth: { kind: "none" } } : {}),
      service: trusted.metadata,
    });
    let started: Awaited<ReturnType<typeof startLocalManagedMcpAuthorization>>;
    try {
      started = await startLocalManagedMcpAuthorization(config, ENGINE_GLOBAL_RUNTIME_CONFIG_ID, name);
    } catch (error) {
      await discard(name, false);
      throw error instanceof ApiError ? error : new ApiError(502, "managed_mcp_connection_failed", CONNECTION_FAILED_MESSAGE);
    }
    if (started.status === "needs_auth") {
      if (origin) origins.set(name, origin);
      return { name, status: "needs_auth", authorizeUrl: started.authorizeUrl };
    }
    await activate(name, origin);
    return { name, status: "connected" };
  }

  async function removeLocalProgram(name: string): Promise<void> {
    await writeGlobalRuntimeOpencodeConfig(config, (current) => ({
      ...current,
      mcp: Object.fromEntries(Object.entries(runtimeMcpMap(current)).filter(([key]) => key !== name)),
    }));
    revokeServiceHosts(name);
    await deps.unregisterEverywhere(name).catch(() => undefined);
  }

  async function connectLocalProgram(program: LocalProgram, origin: Origin | undefined): Promise<ServiceConnectResult> {
    await claimName(program.id);
    await writeGlobalRuntimeOpencodeConfig(config, (current) => ({
      ...current,
      mcp: { ...runtimeMcpMap(current), [program.id]: { type: "local", command: [program.runtime, ...program.args], enabled: true } },
    }));
    try {
      allowServiceHosts(program.id, program.hosts);
      await deps.registerEverywhere(program.id);
    } catch (error) {
      await removeLocalProgram(program.id);
      throw error;
    }
    recordGlobalAudit({
      kind: "service.connected",
      actor: "user",
      subject: program.id,
      detail: { kind: program.kind, reviewed: true, hosts: program.hosts.join(",") },
    });
    notify(program.id, "connected");
    await followUp(origin, `${readableName(program.name)} is now connected and its tools are available. Continue the person's earlier request.`);
    return { name: program.id, status: "connected" };
  }

  async function signedInToBrowser(
    candidate: ServiceConnectRequest["candidate"],
    origin: Origin | undefined,
  ): Promise<ServiceConnectResult> {
    if (candidate.source !== "reviewed" && candidate.source !== "website") throw notAllowed("Only a website can be signed in to from the browser.");
    const entry = candidate.source === "reviewed" ? catalog.find((service) => service.id === candidate.catalogId) : undefined;
    if (candidate.source === "reviewed" && entry?.kind !== "browser-fallback") throw notAllowed("That service is not in the reviewed list.");
    const siteUrl = entry?.kind === "browser-fallback" ? entry.siteUrl : candidate.siteUrl;
    if (!siteUrl) throw new ApiError(400, "invalid_payload", "A site is required");
    const displayName = readableName(entry?.name ?? candidate.name);
    recordGlobalAudit({
      kind: "service.browser_signin",
      actor: "user",
      subject: candidate.connectionName,
      detail: { reviewed: entry !== undefined, host: hostOf(siteUrl) },
    });
    await followUp(origin, `The person signed in to ${displayName} in the built-in browser. Continue their earlier request using the browser for that site.`);
    return { name: candidate.connectionName, status: "signed_in" };
  }

  return {
    async connect(body) {
      const parsed = serviceConnectRequestSchema.safeParse(body);
      if (!parsed.success) throw new ApiError(400, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid request");
      const { candidate, apiKey, workspaceId, sourceSessionId } = parsed.data;
      const origin = originOf(workspaceId, sourceSessionId);
      if (candidate.kind === "browser-fallback") return signedInToBrowser(candidate, origin);
      const program = candidate.source === "reviewed" ? localProgramsOf(catalog).find((entry) => entry.id === candidate.catalogId) : undefined;
      if (program) return connectLocalProgram(program, origin);
      return connectRemote(trustedService(candidate), apiKey, origin);
    },

    async completeAuthorization(state, code, issuer) {
      const { name } = await localManagedMcpAuthorizationTarget(config, state);
      const origin = origins.get(name);
      origins.delete(name);
      try {
        await completeLocalManagedMcpAuthorization(config, state, code, issuer);
      } catch (error) {
        await discard(name, false);
        notify(name, "failed");
        throw error;
      }
      await activate(name, origin);
      return name;
    },

    async list() {
      const { connections } = await listLocalManagedMcpConnectionsSafe(config, ENGINE_GLOBAL_RUNTIME_CONFIG_ID);
      const programs: ServiceConnectionSummary[] = [];
      for (const program of localProgramsOf(catalog)) {
        if (!(await isLocalProgramConnected(config, program))) continue;
        programs.push({
          name: program.id,
          displayName: program.name,
          kind: program.kind,
          reviewed: true,
          ...(program.icon ? { icon: program.icon } : {}),
          status: "connected",
          hosts: program.hosts,
          lastError: null,
        });
      }
      const remote = connections.flatMap((connection) => connection.service
        ? [{
          name: connection.name,
          displayName: connection.service.displayName,
          kind: connection.service.kind,
          reviewed: connection.service.reviewed,
          ...(connection.service.icon ? { icon: connection.service.icon } : {}),
          status: connection.status,
          hosts: connection.service.hosts,
          lastError: connection.lastError,
        }]
        : []);
      return [...programs, ...remote];
    },

    async disconnect(name) {
      const program = localProgramsOf(catalog).find((entry) => entry.id === name);
      if (program && await isLocalProgramConnected(config, program)) {
        await removeLocalProgram(name);
        recordGlobalAudit({ kind: "service.disconnected", actor: "user", subject: name, detail: { kind: program.kind, reviewed: true } });
        notify(name, "removed");
        return;
      }
      const existing = await existingServiceConnection(name);
      if (!existing?.service) throw new ApiError(404, "service_not_found", "That connection does not exist");
      await deleteLocalManagedMcp(config, ENGINE_GLOBAL_RUNTIME_CONFIG_ID, name);
      origins.delete(name);
      await deps.unregisterEverywhere(name);
      recordGlobalAudit({ kind: "service.disconnected", actor: "user", subject: name, detail: { kind: existing.service.kind, reviewed: existing.service.reviewed } });
      notify(name, "removed");
    },
  };
}
