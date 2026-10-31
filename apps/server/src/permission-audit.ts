/**
 * Permission audit: Records permission decisions and lifecycle events
 * into Harness's global audit log instead of replaying grants.
 */
import type { EnginePoolConnection, EnginePoolLogger } from "./engine-pool.js";
import { BoundedSseFrameBuffer } from "./engine-pool.js";
import { buildEngineAuthProbeHeader } from "./engine-registry.js";
import { loopbackFetch } from "./server-fetch.js";
import type { ServerConfig } from "./types.js";
import { recordGlobalAudit } from "./audit.js";
import { openRuntimeSqliteDatabase, runtimeDbPath } from "./runtime-db.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0) : [];
}

function sseFramePayload(frame: string): unknown {
  const data = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .join("\n");
  if (!data) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

export interface PermissionAuditRecorderOptions {
  config: ServerConfig;
  /** The engine to observe; null while no primary is serving. */
  primary: () => EnginePoolConnection | null;
  /** Map an engine instance directory to the Harness workspace it serves; null for directories Harness does not own. */
  workspaceIdForDirectory: (directory: string) => Promise<string | null>;
  logger?: EnginePoolLogger;
  reconnectMs?: number;
  fetchImpl?: typeof loopbackFetch;
  maxSessions?: number;
  maxIdsPerSession?: number;
}

export interface PermissionAuditRecorder {
  stop: () => void;
  ready?: Promise<void>;
}

const DEFAULT_MAX_SESSIONS = 500;
const DEFAULT_MAX_IDS_PER_SESSION = 50;

/**
 * Follow the engine's global event stream and record permission lifecycle
 * events (asked, replied, abandoned) into the global audit log.
 * Never answers on the user's behalf.
 */
export function startPermissionAuditRecorder(options: PermissionAuditRecorderOptions): PermissionAuditRecorder {
  const fetchImpl = options.fetchImpl ?? loopbackFetch;
  const reconnectMs = options.reconnectMs ?? 1_000;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxIdsPerSession = options.maxIdsPerSession ?? DEFAULT_MAX_IDS_PER_SESSION;

  // Drop legacy table on start if present in the runtime database
  const readyPromise = openRuntimeSqliteDatabase(runtimeDbPath(options.config))
    .then((db) => {
      db.close?.();
    })
    .catch((error) => {
      options.logger?.log("warn", "could not drop legacy table on recorder start", { error: String(error) });
    });

  // Track unanswered requests per session: sessionId -> { workspaceId, requestIds }
  const sessions = new Map<string, { workspaceId: string | null; requestIds: Set<string> }>();
  const requestToSession = new Map<string, string>();

  let stopped = false;
  let active: AbortController | null = null;

  const addUnanswered = (sessionId: string, requestId: string, workspaceId: string | null) => {
    if (!sessions.has(sessionId)) {
      if (sessions.size >= maxSessions) {
        const oldestSessionKey = sessions.keys().next().value;
        if (oldestSessionKey !== undefined) {
          const oldestEntry = sessions.get(oldestSessionKey);
          if (oldestEntry) {
            for (const id of oldestEntry.requestIds) {
              requestToSession.delete(id);
            }
          }
          sessions.delete(oldestSessionKey);
        }
      }
      sessions.set(sessionId, { workspaceId, requestIds: new Set<string>() });
    }
    const entry = sessions.get(sessionId)!;
    entry.workspaceId = workspaceId ?? entry.workspaceId;
    if (!entry.requestIds.has(requestId)) {
      if (entry.requestIds.size >= maxIdsPerSession) {
        const oldestRequestId = entry.requestIds.values().next().value;
        if (oldestRequestId !== undefined) {
          entry.requestIds.delete(oldestRequestId);
          requestToSession.delete(oldestRequestId);
        }
      }
      entry.requestIds.add(requestId);
      requestToSession.set(requestId, sessionId);
    }
  };

  const removeUnanswered = (requestId: string, givenSessionId?: string): { sessionId: string; workspaceId: string | null } | null => {
    const sessionId = givenSessionId || requestToSession.get(requestId);
    requestToSession.delete(requestId);
    if (!sessionId) return null;
    const entry = sessions.get(sessionId);
    if (!entry) return { sessionId, workspaceId: null };
    entry.requestIds.delete(requestId);
    if (entry.requestIds.size === 0) {
      sessions.delete(sessionId);
    }
    return { sessionId, workspaceId: entry.workspaceId };
  };

  const clearOrphans = (sessionId: string): { workspaceId: string | null; requestIds: string[] } => {
    const entry = sessions.get(sessionId);
    if (!entry) return { workspaceId: null, requestIds: [] };
    const ids = Array.from(entry.requestIds);
    for (const id of ids) {
      requestToSession.delete(id);
    }
    sessions.delete(sessionId);
    return { workspaceId: entry.workspaceId, requestIds: ids };
  };

  const onAsked = async (directory: string, properties: Record<string, unknown>) => {
    const requestId = typeof properties.id === "string" ? properties.id : "";
    const sessionId =
      typeof properties.sessionID === "string"
        ? properties.sessionID
        : typeof properties.sessionId === "string"
          ? properties.sessionId
          : "";
    const permission = typeof properties.permission === "string" ? properties.permission : "";
    if (!requestId || !sessionId || !permission) return;

    const patterns = stringList(properties.patterns);
    const pattern = (patterns[0] ?? "").slice(0, 200);
    const workspaceId = await options.workspaceIdForDirectory(directory);

    recordGlobalAudit({
      kind: "permission.asked",
      actor: "harness",
      subject: requestId,
      detail: {
        sessionId,
        permission,
        pattern,
        workspaceId,
      },
    });

    addUnanswered(sessionId, requestId, workspaceId);
  };

  const onReplied = async (directory: string, properties: Record<string, unknown>) => {
    const requestId =
      typeof properties.requestID === "string"
        ? properties.requestID
        : typeof properties.id === "string"
          ? properties.id
          : "";
    if (!requestId) return;

    const givenSessionId =
      typeof properties.sessionID === "string"
        ? properties.sessionID
        : typeof properties.sessionId === "string"
          ? properties.sessionId
          : undefined;
    const reply =
      typeof properties.reply === "string"
        ? properties.reply
        : typeof properties.response === "string"
          ? properties.response
          : "";

    const tracked = removeUnanswered(requestId, givenSessionId);
    const sessionId = givenSessionId || tracked?.sessionId || "";
    const workspaceId = (await options.workspaceIdForDirectory(directory)) ?? tracked?.workspaceId ?? null;

    recordGlobalAudit({
      kind: "permission.replied",
      actor: "user",
      subject: requestId,
      detail: {
        sessionId,
        reply,
        workspaceId,
      },
    });
  };

  const onSessionTerminal = async (directory: string, properties: Record<string, unknown>) => {
    const sessionId =
      typeof properties.sessionID === "string"
        ? properties.sessionID
        : typeof properties.sessionId === "string"
          ? properties.sessionId
          : "";
    if (!sessionId) return;

    const workspaceIdFromDir = await options.workspaceIdForDirectory(directory);
    const { workspaceId: trackedWorkspaceId, requestIds } = clearOrphans(sessionId);
    const workspaceId = workspaceIdFromDir ?? trackedWorkspaceId ?? null;

    for (const requestId of requestIds) {
      recordGlobalAudit({
        kind: "permission.abandoned",
        actor: "harness",
        subject: requestId,
        detail: {
          sessionId,
          workspaceId,
        },
      });
    }
  };

  const handleFrame = async (frame: string) => {
    if (
      !frame.includes("permission.asked") &&
      !frame.includes("permission.replied") &&
      !frame.includes("session.idle") &&
      !frame.includes("session.error")
    ) return;

    const payload = sseFramePayload(frame);
    if (!isRecord(payload) || typeof payload.directory !== "string" || !isRecord(payload.payload)) return;
    const event = payload.payload;
    const properties = isRecord(event.properties) ? event.properties : {};

    if (event.type === "permission.asked") {
      await onAsked(payload.directory, properties);
    } else if (event.type === "permission.replied") {
      await onReplied(payload.directory, properties);
    } else if (event.type === "session.idle" || event.type === "session.error") {
      await onSessionTerminal(payload.directory, properties);
    }
  };

  const consume = async (body: ReadableStream<Uint8Array>, signal: AbortSignal) => {
    const reader = body.getReader();
    const frames = new BoundedSseFrameBuffer();
    try {
      while (!signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done) return;
        const parsed = frames.push(chunk.value);
        for (const frame of parsed.frames) await handleFrame(frame);
        if (parsed.overflow) return;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  };

  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

  const run = async () => {
    while (!stopped) {
      const connection = options.primary();
      if (!connection) {
        await sleep(reconnectMs);
        continue;
      }
      const controller = new AbortController();
      active = controller;
      const follow = setInterval(() => {
        if (options.primary()?.baseUrl !== connection.baseUrl) controller.abort();
      }, 500);
      follow.unref?.();
      try {
        const response = await fetchImpl(new URL("/global/event", connection.baseUrl).toString(), {
          headers: { Authorization: buildEngineAuthProbeHeader(connection.username, connection.password) },
          signal: controller.signal,
        });
        if (response.ok && response.body) await consume(response.body, controller.signal);
      } catch {
        // Stream drops reconnect below
      } finally {
        clearInterval(follow);
        if (active === controller) active = null;
      }
      sessions.clear();
      requestToSession.clear();
      if (!stopped) await sleep(reconnectMs);
    }
  };

  void run();

  return {
    stop: () => {
      stopped = true;
      active?.abort();
    },
    ready: readyPromise,
  };
}
