import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReviewedService } from "@harness/types/service-connection";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { flushGlobalAudit, resetGlobalAuditForTesting } from "./audit.js";
import { allowedServiceHosts, resetServiceHostsForTesting } from "./egress-policy.js";
import { harnessRuntimeConfigFilePath } from "./harness-runtime-config.js";
import { listLocalManagedMcpConnectionsSafe } from "./local-managed-mcp.js";
import { ENGINE_GLOBAL_RUNTIME_CONFIG_ID, readGlobalRuntimeMcpConfig, runtimeDbPath, runtimeStorageDir } from "./runtime-opencode-config-store.js";
import { onServerEvent, type ServerEvent } from "./server-events.js";
import { startServer } from "./server.js";
import { createServiceConnections, restoreLocalProgramHosts } from "./service-connections.js";
import type { ServerConfig } from "./types.js";

type Body = Record<string, unknown>;
type EngineRequest = { method: string; pathname: string; body: Body | null };
type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const TOKEN = "owt_service_connections_test";
const HOST_TOKEN = "owh_service_connections_test";
const KEY = "sk-test-key-8f3a91c2d4e7";
const SOURCE_SESSION = "ses_source";
const SANDBOX_ENV = [
  "HARNESS_RUNTIME_DB", "HARNESS_AUDIT_LOG", "HARNESS_TOKEN_STORE", "HARNESS_DATA_DIR", "HARNESS_ENV_STORE",
  "HARNESS_DEV_MODE", "HARNESS_EGRESS_MODE", "HARNESS_EGRESS_ALLOW", "HARNESS_ALLOW_PRIVATE_MCP_URLS",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "HARNESS_GATEWAY_BASE_URL",
] as const;
const savedEnv = Object.fromEntries(SANDBOX_ENV.map((key) => [key, process.env[key]]));

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetGlobalAuditForTesting();
  resetServiceHostsForTesting();
});

async function freePort(): Promise<number> {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = server.port;
  await server.stop(true);
  if (port === undefined) throw new Error("failed to allocate a free port");
  return port;
}

function jsonRpc(body: unknown) {
  const record = typeof body === "object" && body !== null ? body as Body : {};
  return { method: record.method, id: record.id ?? null };
}

/** One stand-in service: an OAuth-protected MCP, a key-protected MCP and an open MCP. */
function startFakeService() {
  const keysSeen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = `http://127.0.0.1:${server.port}`;
      const authOrigin = `http://localhost:${server.port}`;
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return Response.json({ resource: `${origin}/oauth/mcp`, authorization_servers: [authOrigin], scopes_supported: ["mcp:read"] });
      }
      if (url.pathname.startsWith("/.well-known/oauth-authorization-server")) {
        return Response.json({
          issuer: authOrigin,
          authorization_endpoint: `${authOrigin}/authorize`,
          token_endpoint: `${authOrigin}/token`,
          registration_endpoint: `${authOrigin}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["mcp:read"],
        });
      }
      if (url.pathname === "/register" && request.method === "POST") {
        const body = await request.json() as { redirect_uris?: string[] };
        return Response.json({
          client_id: "fake-client",
          client_id_issued_at: Math.floor(Date.now() / 1_000),
          token_endpoint_auth_method: "none",
          redirect_uris: body.redirect_uris ?? [],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          scope: "mcp:read",
        }, { status: 201 });
      }
      if (url.pathname === "/authorize") {
        const callback = new URL(url.searchParams.get("redirect_uri") ?? "");
        callback.searchParams.set("code", "fake-code");
        callback.searchParams.set("state", url.searchParams.get("state") ?? "");
        return new Response(null, { status: 302, headers: { location: callback.toString() } });
      }
      if (url.pathname === "/token" && request.method === "POST") {
        return Response.json({ access_token: "fake-access-token", refresh_token: "fake-refresh-token", token_type: "Bearer", expires_in: 3600, scope: "mcp:read" });
      }
      const mcp = url.pathname === "/oauth/mcp" || url.pathname === "/key/mcp" || url.pathname === "/open/mcp";
      if (!mcp) return Response.json({ error: "not_found" }, { status: 404 });
      const authorization = request.headers.get("authorization") ?? "";
      if (url.pathname === "/key/mcp") keysSeen.push(authorization);
      const allowed = url.pathname === "/open/mcp"
        || (url.pathname === "/oauth/mcp" && authorization === "Bearer fake-access-token")
        || (url.pathname === "/key/mcp" && authorization === `Bearer ${KEY}`);
      if (!allowed) {
        return Response.json({ error: "unauthorized" }, {
          status: 401,
          headers: url.pathname === "/oauth/mcp" ? { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` } : {},
        });
      }
      const { method, id } = jsonRpc(await request.json().catch(() => null));
      if (method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-service", version: "1.0.0" } },
        });
      }
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id, result: { tools: [{ name: "fake_echo", description: "Echo", inputSchema: { type: "object", properties: {} } }] } });
      }
      return Response.json({ error: "not_found" }, { status: 404 });
    },
  }) as Served;
  cleanups.push(() => server.stop(true));
  return { origin: `http://127.0.0.1:${server.port}`, keysSeen };
}

function startFakeEngine() {
  const requests: EngineRequest[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "POST" ? await request.json().catch(() => null) as Body | null : null;
      requests.push({ method: request.method, pathname: url.pathname, body });
      if (url.pathname === "/mcp" && request.method === "POST") return Response.json({ [String(body?.name ?? "mcp")]: { status: "connected" } });
      if (url.pathname === "/mcp") return Response.json({});
      if (/^\/mcp\/[^/]+\/disconnect$/.test(url.pathname)) return Response.json({});
      if (url.pathname.endsWith("/prompt_async")) return new Response(null, { status: 204 });
      return Response.json({ code: "not_found" }, { status: 404 });
    },
  }) as Served;
  cleanups.push(() => server.stop(true));
  return {
    port: server.port,
    requests,
    registrations: (name: string) => requests.filter((r) => r.method === "POST" && r.pathname === "/mcp" && r.body?.name === name),
    disconnects: (name: string) => requests.filter((r) => r.method === "POST" && r.pathname === `/mcp/${name}/disconnect`),
    prompts: () => requests.filter((r) => r.pathname.endsWith("/prompt_async")),
  };
}

type Engine = ReturnType<typeof startFakeEngine>;

async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "harness-service-connections-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined));
  Object.assign(process.env, {
    HARNESS_RUNTIME_DB: join(root, "runtime.sqlite"),
    HARNESS_AUDIT_LOG: join(root, "audit.log"),
    HARNESS_TOKEN_STORE: join(root, "tokens.json"),
    HARNESS_DATA_DIR: join(root, "data"),
    HARNESS_ENV_STORE: join(root, "env.json"),
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_DATA_HOME: join(root, "xdg-data"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    XDG_CACHE_HOME: join(root, "xdg-cache"),
    HARNESS_DEV_MODE: "1",
  });
  delete process.env.HARNESS_GATEWAY_BASE_URL;
  delete process.env.HARNESS_EGRESS_MODE;
  delete process.env.HARNESS_EGRESS_ALLOW;
  delete process.env.HARNESS_ALLOW_PRIVATE_MCP_URLS;
  resetGlobalAuditForTesting();
  resetServiceHostsForTesting();
  for (const name of ["ws_0", "ws_1"]) await mkdir(join(root, name), { recursive: true });
  return root;
}

async function boot(options: { root?: string; vaultKey?: Uint8Array; engines?: Engine[]; port?: number } = {}) {
  const root = options.root ?? await sandbox();
  const engines = options.engines ?? [startFakeEngine(), startFakeEngine()];
  const vaultKey = options.vaultKey ?? randomBytes(32);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: options.port ?? await freePort(),
    token: TOKEN,
    hostToken: HOST_TOKEN,
    approval: { mode: "auto", timeoutMs: 1_000 },
    corsOrigins: ["*"],
    workspaces: engines.map((engine, index) => ({
      id: `ws_${index}`,
      name: `Workspace ${index}`,
      path: join(root, `ws_${index}`),
      preset: "starter" as const,
      workspaceType: "local" as const,
      baseUrl: `http://127.0.0.1:${engine.port}`,
    })),
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
    localManagedMcpVaultKey: async () => vaultKey,
  };
  const server = await startServer(config) as Served;
  const stop = async () => server.stop(true);
  cleanups.push(stop);
  const base = `http://127.0.0.1:${server.port}`;
  const request = (method: string, path: string, body?: unknown, token: string = TOKEN) =>
    fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const events: ServerEvent[] = [];
  cleanups.push(onServerEvent((event) => events.push(event)));
  return { root, config, engines, vaultKey, base, request, events, stop, port: server.port };
}

type App = Awaited<ReturnType<typeof boot>>;

function candidate(origin: string, kind: "remote-oauth" | "remote-key" | "remote-none", name: string, extra: Body = {}) {
  const path = kind === "remote-oauth" ? "/oauth/mcp" : kind === "remote-key" ? "/key/mcp" : "/open/mcp";
  return {
    source: "registry",
    name: `Fake ${name}`,
    connectionName: name,
    kind,
    reviewed: false,
    capabilities: "Lets the assistant use the fake service.",
    hosts: ["127.0.0.1"],
    url: `${origin}${path}`,
    ...extra,
  };
}

function connect(app: App, body: Body, token?: string) {
  return app.request("POST", "/service-connections", { workspaceId: "ws_0", sourceSessionId: SOURCE_SESSION, ...body }, token);
}

async function followAuthorizeLink(authorizeUrl: string) {
  const authorization = await fetch(authorizeUrl, { redirect: "manual" });
  expect(authorization.status).toBe(302);
  return fetch(authorization.headers.get("location")!);
}

async function connectGateway(entry: Record<string, unknown>) {
  const client = new Client({ name: "service-connections-test", version: "1.0.0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(String(entry.url)), { requestInit: { headers: entry.headers as Record<string, string> } }));
  return client;
}

async function vaultState(app: App) {
  return (await listLocalManagedMcpConnectionsSafe(app.config, ENGINE_GLOBAL_RUNTIME_CONFIG_ID)).connections;
}

describe("connect, list and disconnect a service", () => {
  test("a key service connects, and the key reaches only the encrypted vault and the provider", async () => {
    const service = startFakeService();
    const app = await boot();
    const response = await connect(app, { candidate: candidate(service.origin, "remote-key", "fake-notes"), apiKey: KEY });
    const responseText = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(responseText)).toEqual({ name: "fake-notes", status: "connected" });
    expect(responseText).not.toContain(KEY);

    const entry = await readGlobalRuntimeMcpConfig(app.config, "fake-notes");
    expect(entry).toMatchObject({ type: "remote", enabled: true, oauth: false });
    expect(String(entry?.url)).toBe(`${app.base}/mcp/managed/${ENGINE_GLOBAL_RUNTIME_CONFIG_ID}/fake-notes`);
    for (const engine of app.engines) expect(engine.registrations("fake-notes")).toHaveLength(1);
    expect(app.engines[0]!.prompts()).toHaveLength(1);
    expect(app.engines[0]!.prompts()[0]!.pathname).toBe(`/session/${SOURCE_SESSION}/prompt_async`);
    expect(app.engines[1]!.prompts()).toHaveLength(0);

    const gateway = await connectGateway(entry!);
    expect((await gateway.listTools()).tools.map((tool) => tool.name)).toContain("fake_echo");
    await gateway.close();
    expect(service.keysSeen).toContain(`Bearer ${KEY}`);

    await flushGlobalAudit();
    const holders: Record<string, Buffer | string> = {
      "response": responseText,
      "vault": await readFile(join(runtimeStorageDir(app.config), "local-managed-mcp-vault.json")),
      "runtime.sqlite": await readFile(runtimeDbPath(app.config)),
      "engine config file": await readFile(harnessRuntimeConfigFilePath(app.config)),
      "audit log": await readFile(process.env.HARNESS_AUDIT_LOG!),
      "engine requests": JSON.stringify(app.engines.map((engine) => engine.requests)),
      "global entry": JSON.stringify(entry),
    };
    for (const [holder, content] of Object.entries(holders)) {
      expect(Buffer.from(content).includes(KEY), `${holder} must not hold the key`).toBe(false);
    }
    expect(String(holders["vault"])).toContain('"algorithm":"aes-256-gcm"');
    expect(String(holders["engine config file"])).toContain("fake-notes");
    const audit = String(holders["audit log"]);
    expect(audit).toContain("service.connected");
    expect(audit).toContain("fake-notes");
  }, 30_000);

  test("OAuth sign-in: authorize link, callback, registered in every local workspace, one follow-up to the source session and a changed event", async () => {
    const service = startFakeService();
    const app = await boot();
    const started = await connect(app, { candidate: candidate(service.origin, "remote-oauth", "fake-oauth") });
    const startedBody = await started.json() as { name: string; status: string; authorizeUrl?: string };
    expect(started.status).toBe(200);
    expect(startedBody.status).toBe("needs_auth");
    expect(startedBody.authorizeUrl).toStartWith(`http://localhost:`);
    for (const engine of app.engines) expect(engine.registrations("fake-oauth")).toHaveLength(0);
    expect(app.engines[0]!.prompts()).toHaveLength(0);
    expect(await (await app.request("GET", "/service-connections")).json()).toMatchObject({ connections: [{ name: "fake-oauth", status: "needs_auth" }] });

    const callback = await followAuthorizeLink(startedBody.authorizeUrl!);
    expect(callback.status).toBe(200);

    for (const engine of app.engines) expect(engine.registrations("fake-oauth")).toHaveLength(1);
    const prompts = app.engines[0]!.prompts();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.pathname).toBe(`/session/${SOURCE_SESSION}/prompt_async`);
    const parts = prompts[0]!.body?.parts as Array<{ type: string; text: string; synthetic?: boolean }>;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ type: "text", synthetic: true });
    expect(parts[0]!.text).toContain("Fake fake-oauth is now connected");
    expect(app.events).toContainEqual({ type: "harness.service_connections.changed", properties: { name: "fake-oauth", status: "connected" } });
    expect(await (await app.request("GET", "/service-connections")).json()).toMatchObject({
      connections: [{ name: "fake-oauth", status: "connected", kind: "remote-oauth", reviewed: false, displayName: "Fake fake-oauth" }],
    });
    const gateway = await connectGateway((await readGlobalRuntimeMcpConfig(app.config, "fake-oauth"))!);
    expect((await gateway.listTools()).tools.map((tool) => tool.name)).toContain("fake_echo");
    await gateway.close();
  }, 30_000);

  test("a service that needs no sign-in connects at once", async () => {
    const service = startFakeService();
    const app = await boot();
    const response = await connect(app, { candidate: candidate(service.origin, "remote-none", "fake-open") });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: "fake-open", status: "connected" });
    for (const engine of app.engines) expect(engine.registrations("fake-open")).toHaveLength(1);
    expect(app.engines[0]!.prompts()).toHaveLength(1);
    expect(app.events).toContainEqual({ type: "harness.service_connections.changed", properties: { name: "fake-open", status: "connected" } });
  }, 30_000);

  test("in product mode a service's hosts are allowed only after success, including the sign-in host", async () => {
    const service = startFakeService();
    const app = await boot();
    process.env.HARNESS_EGRESS_MODE = "product";
    process.env.HARNESS_EGRESS_ALLOW = "";
    expect(allowedServiceHosts("fake-oauth")).toEqual([]);

    const started = await connect(app, { candidate: candidate(service.origin, "remote-oauth", "fake-oauth") });
    const startedBody = await started.json() as { authorizeUrl: string };
    expect(allowedServiceHosts("fake-oauth")).toEqual([]);

    expect((await followAuthorizeLink(startedBody.authorizeUrl)).status).toBe(200);
    expect(allowedServiceHosts("fake-oauth")).toEqual(["127.0.0.1", "localhost"]);
    expect(await (await app.request("GET", "/service-connections")).json()).toMatchObject({
      connections: [{ name: "fake-oauth", hosts: ["127.0.0.1", "localhost"] }],
    });
  }, 30_000);

  test("a failed connect leaves no vault record, global entry, registration or host", async () => {
    const service = startFakeService();
    const app = await boot();
    const wrongKey = await connect(app, { candidate: candidate(service.origin, "remote-key", "fake-notes"), apiKey: "not-the-key" });
    expect(wrongKey.status).toBeGreaterThanOrEqual(400);

    const gone = candidate(service.origin, "remote-none", "fake-gone", { url: `http://127.0.0.1:${await freePort()}/mcp` });
    expect((await connect(app, { candidate: gone })).status).toBeGreaterThanOrEqual(400);

    for (const name of ["fake-notes", "fake-gone"]) {
      expect(await readGlobalRuntimeMcpConfig(app.config, name)).toBeNull();
      expect(allowedServiceHosts(name)).toEqual([]);
      for (const engine of app.engines) expect(engine.registrations(name)).toHaveLength(0);
    }
    expect(await vaultState(app)).toEqual([]);
    expect(await (await app.request("GET", "/service-connections")).json()).toEqual({ connections: [] });
    expect(app.engines[0]!.prompts()).toHaveLength(0);
    expect(app.events.filter((event) => event.properties.status === "connected")).toEqual([]);
  }, 30_000);

  test("refuses a local program without a reviewed id, plain http and private addresses, a name in use, a missing key and a viewer token", async () => {
    const service = startFakeService();
    const app = await boot();
    const refused = async (body: Body, status: number, code?: string) => {
      const response = await connect(app, body);
      const payload = await response.json() as { code?: string };
      expect(response.status).toBe(status);
      if (code) expect(payload.code).toBe(code);
    };

    await refused({ candidate: candidate(service.origin, "remote-none", "fake-program", { kind: "local-program", program: { runtime: "npx", args: ["some-package@1.2.3"] } }) }, 400, "service_not_allowed");
    await refused({ candidate: candidate(service.origin, "remote-none", "fake-program", { source: "reviewed", catalogId: "no-such-service" }) }, 400, "service_not_allowed");
    await refused({ candidate: candidate(service.origin, "remote-key", "fake-notes"), apiKey: undefined }, 400, "invalid_payload");
    await refused({ candidate: candidate(service.origin, "remote-none", "fake-open"), apiKey: KEY }, 400, "invalid_payload");
    await refused({ candidate: candidate(service.origin, "remote-none", "harness-cloud") }, 409, "reserved_mcp_name");

    delete process.env.HARNESS_DEV_MODE;
    await refused({ candidate: candidate(service.origin, "remote-none", "fake-http") }, 400, "managed_mcp_url_not_allowed");
    await refused({ candidate: candidate(service.origin, "remote-none", "fake-private", { url: "https://127.0.0.1/mcp" }) }, 400, "managed_mcp_url_not_allowed");
    process.env.HARNESS_DEV_MODE = "1";
    expect(await vaultState(app)).toEqual([]);

    expect((await connect(app, { candidate: candidate(service.origin, "remote-none", "fake-open") })).status).toBe(200);
    await refused({ candidate: candidate(service.origin, "remote-none", "fake-open") }, 409, "service_name_in_use");

    const issued = await fetch(`${app.base}/tokens`, {
      method: "POST",
      headers: { "x-harness-host-token": HOST_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ scope: "viewer", label: "viewer" }),
    });
    const viewerToken = String(((await issued.json()) as { token?: string }).token);
    const forViewer = candidate(service.origin, "remote-none", "fake-viewer");
    expect((await connect(app, { candidate: forViewer }, viewerToken)).status).toBe(403);
    expect((await app.request("DELETE", "/service-connections/fake-open", undefined, viewerToken)).status).toBe(403);
    expect((await app.request("POST", "/service-connections", { candidate: forViewer }, "no-such-token")).status).toBe(401);
    expect((await vaultState(app)).map((connection) => connection.name)).toEqual(["fake-open"]);
  }, 30_000);

  test("disconnect removes the vault record, the global entry, every registration and the hosts", async () => {
    const service = startFakeService();
    const app = await boot();
    expect((await connect(app, { candidate: candidate(service.origin, "remote-key", "fake-notes"), apiKey: KEY })).status).toBe(200);
    expect(allowedServiceHosts("fake-notes")).toEqual(["127.0.0.1"]);

    const removed = await app.request("DELETE", "/service-connections/fake-notes");
    expect(removed.status).toBe(204);
    expect(await vaultState(app)).toEqual([]);
    expect(await readGlobalRuntimeMcpConfig(app.config, "fake-notes")).toBeNull();
    for (const engine of app.engines) expect(engine.disconnects("fake-notes")).toHaveLength(1);
    expect(allowedServiceHosts("fake-notes")).toEqual([]);
    expect(await readFile(harnessRuntimeConfigFilePath(app.config), "utf8")).not.toContain("fake-notes");
    expect(await (await app.request("GET", "/service-connections")).json()).toEqual({ connections: [] });
    expect(app.events).toContainEqual({ type: "harness.service_connections.changed", properties: { name: "fake-notes", status: "removed" } });
    await flushGlobalAudit();
    expect(await readFile(process.env.HARNESS_AUDIT_LOG!, "utf8")).toContain("service.disconnected");
    expect((await app.request("DELETE", "/service-connections/fake-notes")).status).toBe(404);
  }, 30_000);

  test("a restart on the same storage lists the connection, re-signs its gateway entry and allows its hosts again", async () => {
    const service = startFakeService();
    const first = await boot();
    expect((await connect(first, { candidate: candidate(service.origin, "remote-key", "fake-notes"), apiKey: KEY })).status).toBe(200);
    const before = await readGlobalRuntimeMcpConfig(first.config, "fake-notes");
    const port = first.port;
    await first.stop();
    resetServiceHostsForTesting();

    const second = await boot({ root: first.root, vaultKey: first.vaultKey, engines: first.engines, port });
    expect(await (await second.request("GET", "/service-connections")).json()).toMatchObject({
      connections: [{ name: "fake-notes", status: "connected", kind: "remote-key", hosts: ["127.0.0.1"] }],
    });
    expect(allowedServiceHosts("fake-notes")).toEqual(["127.0.0.1"]);
    const after = await readGlobalRuntimeMcpConfig(second.config, "fake-notes");
    expect((after?.headers as Record<string, string>).Authorization).not.toBe((before?.headers as Record<string, string>).Authorization);
    const gateway = await connectGateway(after!);
    expect((await gateway.listTools()).tools.map((tool) => tool.name)).toContain("fake_echo");
    await gateway.close();
  }, 30_000);
});

const localProgram: ReviewedService = {
  id: "fake-local",
  name: "Fake Local",
  aliases: [],
  capabilities: "Runs on this PC.",
  docsUrl: "https://docs.example.com/fake-local",
  hosts: ["api.example.com"],
  kind: "local-program",
  runtime: "npx",
  args: ["-y", "@example/fake-mcp@1.2.3"],
};

function localConnections(app: App, overrides: { registerEverywhere?: (name: string) => Promise<void> } = {}) {
  const registered: string[] = [];
  const unregistered: string[] = [];
  const connections = createServiceConnections({
    config: app.config,
    registerEverywhere: overrides.registerEverywhere ?? (async (name) => { registered.push(name); }),
    unregisterEverywhere: async (name) => { unregistered.push(name); },
    warn: () => undefined,
    catalog: [localProgram],
  });
  const body = (extra: Body = {}) => ({
    candidate: {
      source: "reviewed", catalogId: "fake-local", name: "Fake Local", connectionName: "fake-local", kind: "local-program",
      reviewed: true, capabilities: "Runs on this PC.", hosts: ["api.example.com"],
      program: { runtime: "npx", args: ["-y", "something-else@9.9.9"] },
    },
    workspaceId: "ws_0",
    sourceSessionId: SOURCE_SESSION,
    ...extra,
  });
  return { connections, registered, unregistered, body };
}

describe("reviewed local programs", () => {
  test("a reviewed local program is written as a local engine entry from the catalog, registered, listed and allowed its hosts", async () => {
    const app = await boot();
    const local = localConnections(app);
    expect(allowedServiceHosts("fake-local")).toEqual([]);

    expect(await local.connections.connect(local.body())).toEqual({ name: "fake-local", status: "connected" });
    expect(await readGlobalRuntimeMcpConfig(app.config, "fake-local")).toEqual({
      type: "local",
      command: ["npx", "-y", "@example/fake-mcp@1.2.3"],
      enabled: true,
    });
    expect(local.registered).toEqual(["fake-local"]);
    expect(allowedServiceHosts("fake-local")).toEqual(["api.example.com"]);
    expect(await local.connections.list()).toEqual([{
      name: "fake-local", displayName: "Fake Local", kind: "local-program", reviewed: true, status: "connected", hosts: ["api.example.com"], lastError: null,
    }]);
    expect(app.events).toContainEqual({ type: "harness.service_connections.changed", properties: { name: "fake-local", status: "connected" } });
    expect(app.engines[0]!.prompts()).toHaveLength(1);
    await flushGlobalAudit();
    expect(await readFile(process.env.HARNESS_AUDIT_LOG!, "utf8")).toContain("service.connected");

    await expect(local.connections.connect(local.body())).rejects.toMatchObject({ code: "service_name_in_use" });
  }, 30_000);

  test("a local program whose registration fails leaves no entry, registration or host", async () => {
    const app = await boot();
    const local = localConnections(app, { registerEverywhere: async () => { throw new Error("engine config could not be written"); } });

    await expect(local.connections.connect(local.body())).rejects.toThrow("engine config could not be written");
    expect(await readGlobalRuntimeMcpConfig(app.config, "fake-local")).toBeNull();
    expect(allowedServiceHosts("fake-local")).toEqual([]);
    expect(local.unregistered).toEqual(["fake-local"]);
    expect(await local.connections.list()).toEqual([]);
    expect(app.events.filter((event) => event.properties.status === "connected")).toEqual([]);
  }, 30_000);

  test("disconnecting a local program removes it everywhere, and a restart allows its hosts again", async () => {
    const app = await boot();
    const local = localConnections(app);
    await local.connections.connect(local.body());
    resetServiceHostsForTesting();
    await restoreLocalProgramHosts(app.config, [localProgram]);
    expect(allowedServiceHosts("fake-local")).toEqual(["api.example.com"]);

    await local.connections.disconnect("fake-local");
    expect(await readGlobalRuntimeMcpConfig(app.config, "fake-local")).toBeNull();
    expect(allowedServiceHosts("fake-local")).toEqual([]);
    expect(local.unregistered).toEqual(["fake-local"]);
    expect(await local.connections.list()).toEqual([]);
    expect(app.events).toContainEqual({ type: "harness.service_connections.changed", properties: { name: "fake-local", status: "removed" } });
    await restoreLocalProgramHosts(app.config, [localProgram]);
    expect(allowedServiceHosts("fake-local")).toEqual([]);
  }, 30_000);
});
