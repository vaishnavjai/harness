import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gatewaySession } from "./gateway-session.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

type EngineRequest = { method: string; pathname: string; body: { name?: string; config?: { url?: string } } | null };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];
const FUNCTIONS = "https://proj.example.test/functions/v1";
const CALENDAR = "bbff-calendar";
const envKeys = ["HARNESS_RUNTIME_DB", "HARNESS_DEV_MODE", "HARNESS_GATEWAY_BASE_URL"] as const;
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }).catch(() => undefined);
  gatewaySession.clear();
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

async function freePort(): Promise<number> {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = server.port;
  await server.stop(true);
  if (port === undefined) throw new Error("failed to allocate a free port");
  return port;
}

function startFakeEngine() {
  const requests: EngineRequest[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body = request.method === "POST" ? await request.json().catch(() => null) : null;
      requests.push({ method: request.method, pathname: url.pathname, body });
      if (url.pathname === "/mcp" && request.method === "POST") return Response.json({ [body?.name ?? "mcp"]: { status: "connected" } });
      if (url.pathname === "/mcp") return Response.json({});
      if (/^\/mcp\/[^/]+\/disconnect$/.test(url.pathname)) return Response.json({});
      return Response.json({ code: "not_found" }, { status: 404 });
    },
  });
  stops.push(() => server.stop());
  return {
    port: server.port as number,
    registrations: () => requests.filter((r) => r.method === "POST" && r.pathname === "/mcp" && r.body?.name === CALENDAR),
    disconnects: () => requests.filter((r) => r.method === "POST" && r.pathname === `/mcp/${CALENDAR}/disconnect`),
  };
}

async function boot(gatewayBase: string | null) {
  const root = await mkdtemp(join(tmpdir(), "harness-bbff-calendar-"));
  roots.push(root);
  process.env.HARNESS_RUNTIME_DB = join(root, "runtime.sqlite");
  process.env.HARNESS_DEV_MODE = "1";
  if (gatewayBase) process.env.HARNESS_GATEWAY_BASE_URL = gatewayBase;
  else delete process.env.HARNESS_GATEWAY_BASE_URL;
  const engines = [startFakeEngine(), startFakeEngine()];
  const vaultKey = randomBytes(32);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: await freePort(),
    token: "owt_bbff_calendar_test",
    hostToken: "owh_bbff_calendar_test",
    approval: { mode: "auto", timeoutMs: 1_000 },
    corsOrigins: ["*"],
    workspaces: engines.map((engine, index) => ({
      id: `ws_${index}`,
      name: `Workspace ${index}`,
      path: join(root, `ws${index}`),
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
  const server = await startServer(config);
  stops.push(() => server.stop());
  const call = (method: "PUT" | "DELETE", body?: unknown) =>
    fetch(`http://127.0.0.1:${server.port}/gateway-session`, {
      method,
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { engines, signIn: (accessToken: string) => call("PUT", { accessToken }), signOut: () => call("DELETE") };
}

describe("BBFF calendar registration follows the sign-in", () => {
  test("the first sign-in registers bbff-calendar in every local workspace engine; a token refresh does not; sign-out disconnects it everywhere", async () => {
    const app = await boot(`${FUNCTIONS}/bbff-model`);
    expect(app.engines.every((engine) => engine.registrations().length === 0)).toBe(true);

    expect((await app.signIn("first-token")).status).toBe(204);
    for (const engine of app.engines) {
      expect(engine.registrations()).toHaveLength(1);
      expect(engine.registrations()[0]!.body?.config?.url).toMatch(/\/mcp\/bbff\/calendar$/);
    }

    expect((await app.signIn("refreshed-token")).status).toBe(204);
    for (const engine of app.engines) expect(engine.registrations()).toHaveLength(1);

    expect((await app.signOut()).status).toBe(204);
    for (const engine of app.engines) expect(engine.disconnects()).toHaveLength(1);
  });

  test("without a gateway base URL, sign-in registers nothing", async () => {
    const app = await boot(null);
    expect((await app.signIn("first-token")).status).toBe(204);
    for (const engine of app.engines) expect(engine.registrations()).toHaveLength(0);
  });
});
