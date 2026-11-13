import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildHarnessRuntimeConfigObjectFromSnapshot } from "./harness-runtime-config.js";
import { bbffMcpToken, handleBbffMcpGateway, SIGN_IN_MESSAGE } from "./bbff-mcp-gateway.js";
import { gatewaySession } from "./gateway-session.js";
import { HarnessCapabilitiesKnowledge } from "./opencode-plugins/harness-capabilities-knowledge.js";
import type { ServerConfig } from "./types.js";

const config = { port: 4821 } as unknown as ServerConfig;
const USER_TOKEN = "user-access-token-XYZ";
const originalBase = process.env.HARNESS_GATEWAY_BASE_URL;
const NO_WAIT = { waitMs: 0, pollMs: 1 };
const FUNCTIONS = "https://proj.example.test/functions/v1";

type Call = { url: string; init: RequestInit };
function fakeFetch(reply: () => Response | Promise<Response>, calls: Call[] = []) {
  return async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    return reply();
  };
}

function req(opts: { token?: string | null; host?: string; body?: string; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = {
    host: opts.host ?? `127.0.0.1:${config.port}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...opts.headers,
  };
  if (opts.token !== null) headers.authorization = `Bearer ${opts.token ?? bbffMcpToken(config, "calendar")}`;
  return new Request(`http://127.0.0.1:${config.port}/mcp/bbff/calendar`, {
    method: "POST",
    headers,
    body: opts.body ?? JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }),
  });
}

beforeEach(() => {
  process.env.HARNESS_GATEWAY_BASE_URL = `${FUNCTIONS}/bbff-model`;
  gatewaySession.clear();
});
afterEach(() => {
  if (originalBase === undefined) delete process.env.HARNESS_GATEWAY_BASE_URL;
  else process.env.HARNESS_GATEWAY_BASE_URL = originalBase;
  gatewaySession.clear();
});

describe("BBFF calendar engine config", () => {
  test("the engine config has a bbff-calendar remote MCP pointing at the loopback forwarder only when the BBFF gateway is configured", () => {
    const on = buildHarnessRuntimeConfigObjectFromSnapshot({}, config) as Record<string, any>;
    expect(on.mcp["bbff-calendar"]).toEqual({
      type: "remote",
      url: `http://127.0.0.1:${config.port}/mcp/bbff/calendar`,
      headers: { Authorization: `Bearer ${bbffMcpToken(config, "calendar")}` },
      oauth: false,
      enabled: true,
    });
    // Survives the Connect-name filter and is not part of the stored snapshot.
    const snapshot = { mcp: { "harness-connect-x": { type: "remote", url: "https://x.test" } } };
    const withSnapshot = buildHarnessRuntimeConfigObjectFromSnapshot(snapshot, config) as Record<string, any>;
    expect(Object.keys(withSnapshot.mcp)).toEqual(["bbff-calendar"]);
    expect(JSON.stringify(snapshot)).not.toContain("bbff-calendar");

    delete process.env.HARNESS_GATEWAY_BASE_URL;
    const off = buildHarnessRuntimeConfigObjectFromSnapshot({}, config) as Record<string, any>;
    expect(off.mcp["bbff-calendar"]).toBeUndefined();
  });
});

describe("BBFF MCP forwarder", () => {
  test("the forwarder refuses a missing or wrong engine token (401), a foreign Host (403) and an unknown name (404)", async () => {
    gatewaySession.set(USER_TOKEN);
    const calls: Call[] = [];
    const f = fakeFetch(() => new Response("{}"), calls);
    expect((await handleBbffMcpGateway(config, req({ token: null }), "calendar", f)).status).toBe(401);
    expect((await handleBbffMcpGateway(config, req({ token: "wrong" }), "calendar", f)).status).toBe(401);
    expect((await handleBbffMcpGateway(config, req({ host: "evil.example:4821" }), "calendar", f)).status).toBe(403);
    expect((await handleBbffMcpGateway(config, req({ host: "127.0.0.1:9999" }), "calendar", f)).status).toBe(403);
    expect((await handleBbffMcpGateway(config, req({ token: bbffMcpToken(config, "nope") }), "nope", f)).status).toBe(404);
    expect((await handleBbffMcpGateway(config, req({ token: bbffMcpToken(config, "constructor") }), "constructor", f)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test("without a BBFF sign-in the forwarder answers with a sign-in message and calls nothing", async () => {
    const calls: Call[] = [];
    const f = fakeFetch(() => new Response("{}"), calls);
    const response = await handleBbffMcpGateway(config, req(), "calendar", f, NO_WAIT);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 7, error: { code: -32001, message: SIGN_IN_MESSAGE } });
    expect(calls).toHaveLength(0);

    // A real MCP client surfaces the message (proves the 200 JSON-RPC error shape reads well).
    const client = new Client({ name: "t", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${config.port}/mcp/bbff/calendar`), {
      requestInit: { headers: { Authorization: `Bearer ${bbffMcpToken(config, "calendar")}` } },
      fetch: (async (input: any, init: any) => {
        const r = new Request(input, init);
        r.headers.set("host", `127.0.0.1:${config.port}`);
        return handleBbffMcpGateway(config, r, "calendar", f, NO_WAIT);
      }) as typeof globalThis.fetch,
    });
    await expect(client.connect(transport)).rejects.toThrow(SIGN_IN_MESSAGE);
    expect(calls).toHaveLength(0);
  });

  test("an initialize that arrives before the sign-in waits, and is forwarded with the token once the sign-in lands", async () => {
    const calls: Call[] = [];
    const f = fakeFetch(() => new Response("{}", { headers: { "content-type": "application/json" } }), calls);
    const pending = handleBbffMcpGateway(config, req(), "calendar", f, { waitMs: 2000, pollMs: 5 });
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toHaveLength(0);
    gatewaySession.set(USER_TOKEN);
    const response = await pending;
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test("with no sign-in after the wait, the sign-in error is answered (and a notification still gets 202)", async () => {
    const calls: Call[] = [];
    const f = fakeFetch(() => new Response("{}"), calls);
    const opts = { waitMs: 40, pollMs: 5 };
    const started = Date.now();
    const response = await handleBbffMcpGateway(config, req(), "calendar", f, opts);
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 7, error: { code: -32001, message: SIGN_IN_MESSAGE } });
    const note = req({ body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
    expect((await handleBbffMcpGateway(config, note, "calendar", f, opts)).status).toBe(202);
    expect(calls).toHaveLength(0);
  });

  test("GET and DELETE are 405 with Allow: POST, after the host and engine-token checks", async () => {
    const make = (method: string, o: { token?: string | null; host?: string } = {}) => {
      const headers: Record<string, string> = { host: o.host ?? `127.0.0.1:${config.port}` };
      if (o.token !== null) headers.authorization = `Bearer ${o.token ?? bbffMcpToken(config, "calendar")}`;
      return new Request(`http://127.0.0.1:${config.port}/mcp/bbff/calendar`, { method, headers });
    };
    const f = fakeFetch(() => new Response("{}"));
    for (const method of ["GET", "DELETE"]) {
      const ok = await handleBbffMcpGateway(config, make(method), "calendar", f, NO_WAIT);
      expect(ok.status).toBe(405);
      expect(ok.headers.get("allow")).toBe("POST");
      expect((await handleBbffMcpGateway(config, make(method, { host: "evil.example:4821" }), "calendar", f, NO_WAIT)).status).toBe(403);
      expect((await handleBbffMcpGateway(config, make(method, { token: null }), "calendar", f, NO_WAIT)).status).toBe(401);
    }
  });

  test("the forwarder posts the body unchanged to the calendar function with the user's token, never the engine token or other headers, and streams the reply back", async () => {
    gatewaySession.set(USER_TOKEN);
    const calls: Call[] = [];
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_events", arguments: { a: "é" } } });
    const f = fakeFetch(
      () => new Response("data: {\"ok\":true}\n\n", { status: 201, headers: { "content-type": "text/event-stream", "set-cookie": "x=1" } }),
      calls,
    );
    const response = await handleBbffMcpGateway(
      config,
      req({ body, headers: { "mcp-protocol-version": "2025-06-18", cookie: "secret=1", "x-other": "leak" } }),
      "calendar",
      f,
    );
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe(`${FUNCTIONS}/bbff-calendar-mcp`);
    expect(call.init.method).toBe("POST");
    expect(call.init.body).toBe(body);
    expect(call.init.headers).toEqual({
      Authorization: `Bearer ${USER_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    });
    expect(JSON.stringify(call.init.headers)).not.toContain(bbffMcpToken(config, "calendar"));
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.text()).toBe("data: {\"ok\":true}\n\n");
  });

  test("a network failure or timeout is 502 with a fixed message", async () => {
    gatewaySession.set(USER_TOKEN);
    for (const reply of [
      () => { throw new Error(`connect failed for ${USER_TOKEN}`); },
      () => { throw new DOMException("timed out", "TimeoutError"); },
    ]) {
      const response = await handleBbffMcpGateway(config, req(), "calendar", fakeFetch(reply));
      expect(response.status).toBe(502);
      const text = await response.text();
      expect(text).toBe(JSON.stringify({ error: "upstream_failed", message: "The BBFF calendar could not be reached. Try again." }));
    }
  });

  test("no log line contains either token", async () => {
    gatewaySession.set(USER_TOKEN);
    const lines: string[] = [];
    const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const key of Object.keys(original) as Array<keyof typeof original>) {
      console[key] = (...args: unknown[]) => { lines.push(args.map(String).join(" ")); };
    }
    try {
      const f = fakeFetch(() => new Response("{}"));
      await handleBbffMcpGateway(config, req(), "calendar", f);
      await handleBbffMcpGateway(config, req({ token: "wrong" }), "calendar", f);
      await handleBbffMcpGateway(config, req(), "calendar", fakeFetch(() => { throw new Error(USER_TOKEN); }));
      gatewaySession.clear();
      await handleBbffMcpGateway(config, req(), "calendar", f, NO_WAIT);
    } finally {
      Object.assign(console, original);
    }
    const joined = lines.join("\n");
    expect(joined).not.toContain(USER_TOKEN);
    expect(joined).not.toContain(bbffMcpToken(config, "calendar"));
  });
});

describe("BBFF calendar permissions and knowledge", () => {
  test("calendar list tools are allowed; create, update and delete ask", async () => {
    const { buildRiskConfigPermissions, buildRiskRules } = await import("./tool-risk.js");
    const perms = buildRiskConfigPermissions();
    expect(perms["bbff-calendar_list_calendars"]).toBe("allow");
    expect(perms["bbff-calendar_list_events"]).toBe("allow");
    const rules = buildRiskRules();
    const verdict = (tool: string) => [...rules].reverse().find((r) => r.permission === tool || r.permission === "*_*")?.action;
    expect(verdict("bbff-calendar_list_events")).toBe("allow");
    for (const tool of ["create_event", "update_event", "delete_event"]) {
      expect(verdict(`bbff-calendar_${tool}`)).toBe("ask");
      expect(perms[`bbff-calendar_${tool}`]).toBeUndefined();
    }
  });

  test("the BBFF knowledge text names the calendar tools", async () => {
    const plugin = await HarnessCapabilitiesKnowledge();
    const output = { system: [] as string[] };
    await (plugin as any)["experimental.chat.system.transform"]({}, output);
    const text = output.system.join("\n");
    expect(text).toContain("bbff-calendar tools (list_calendars, list_events, create_event, update_event, delete_event)");
  });
});
