// Real-engine egress spike (stage 1 of the egress allow-list work).
// Opt in with HARNESS_TEST_OPENCODE_BIN=/path/to/opencode (read-only use).
//
// Question: does the pinned engine (OpenCode 1.18.30, a Bun build) send its
// outbound traffic through HTTPS_PROXY / HTTP_PROXY, and keep loopback direct
// under NO_PROXY? Observed with the proxy in record mode (deny all):
//   A: CONNECT for a remote MCP over https is seen by the proxy
//   B: CONNECT for a webfetch tool call is seen by the proxy
//   C: a plain-http remote MCP is seen by the proxy
//   D: a loopback MCP stub is hit directly and the proxy sees no loopback
//   E: the fake model on loopback is hit directly
// RESULT (engine 1.18.30, HTTPS_PROXY/HTTP_PROXY set, NO_PROXY=127.0.0.1,localhost,::1): A yes, B yes, C yes, D yes, E yes.
// VERDICT: GO. The engine honours the proxy variables for remote MCP (https and http) and webfetch,
// and keeps loopback direct. Also seen via the proxy: github.com:443 once at startup (not from this test).
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createManagedOpencodeServer } from "./managed-opencode.js";
import { startEgressProxy } from "./egress-proxy.js";

const opencodeBin = process.env.HARNESS_TEST_OPENCODE_BIN?.trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Points every path the engine and the server read at one temp root. Returns the env and a restore function. */
async function isolate(root: string) {
  const dirs: Record<string, string> = {
    HOME: "home", USERPROFILE: "home", APPDATA: "home/AppData/Roaming", LOCALAPPDATA: "home/AppData/Local",
    XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state",
    HARNESS_DATA_DIR: "harness-data", HARNESS_LOCAL_DATA_DIR: "harness-local",
  };
  const files: Record<string, string> = {
    HARNESS_AUDIT_LOG: "audit.log", HARNESS_RUNTIME_DB: "runtime.sqlite", HARNESS_SERVER_CONFIG: "server.json",
    HARNESS_ENV_STORE: "env-store.json", HARNESS_DESKTOP_BOOTSTRAP_PATH: "bootstrap.json", HARNESS_SERVER_LOG_FILE: "server.log",
  };
  const set: Record<string, string> = {};
  for (const [name, dir] of Object.entries(dirs)) { set[name] = join(root, dir); await mkdir(set[name]!, { recursive: true }); }
  for (const [name, file] of Object.entries(files)) set[name] = join(root, file);
  const saved: Record<string, string | undefined> = {};
  const cleared = Object.keys(process.env).filter((name) => /^(https?_proxy|no_proxy|all_proxy)$/i.test(name) || /^(OPENCODE_|EXA_|PARALLEL_)/.test(name));
  for (const name of [...Object.keys(set), ...cleared]) saved[name] = process.env[name];
  for (const name of cleared) delete process.env[name];
  Object.assign(process.env, set);
  return {
    env: set,
    restore: () => { for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } },
  };
}

function sse(res: http.ServerResponse, chunks: unknown[]) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.end("data: [DONE]\n\n");
}
const chunk = (delta: unknown, finish: string | null) => ({ id: "chatcmpl-gw8", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] });
const textReply = (res: http.ServerResponse, text: string) => sse(res, [chunk({ role: "assistant", content: text }, null), chunk({}, "stop")]);
const toolReply = (res: http.ServerResponse, name: string, args: unknown) => sse(res, [
  chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${name}`, type: "function", function: { name, arguments: "" } }] }, null),
  chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, null),
  chunk({}, "tool_calls"),
]);

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { server, port: (server.address() as net.AddressInfo).port };
}

describe.skipIf(!opencodeBin)("real engine through the egress proxy (spike)", () => {
  test("which engine paths honour the proxy", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-egress-spike-"));
    const workspace = join(root, "workspace");
    await mkdir(workspace, { recursive: true });
    const iso = await isolate(root);
    const modelHits: string[] = [];
    const stubHits: string[] = [];
    const model = await listen((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        modelHits.push(`${req.method} ${req.url}`);
        let lastUser = "";
        let lastRole = "";
        try {
          const messages = JSON.parse(body).messages as Array<{ role: string; content: unknown }>;
          lastRole = messages.at(-1)?.role ?? "";
          const user = [...messages].reverse().find((m) => m.role === "user");
          lastUser = typeof user?.content === "string" ? user.content : JSON.stringify(user?.content ?? "");
        } catch { /* models list etc. */ }
        const fetchMatch = /GW8:webfetch (\S+)/.exec(lastUser);
        if (lastRole !== "tool" && fetchMatch) return toolReply(res, "webfetch", { url: fetchMatch[1], format: "text" });
        textReply(res, "done");
      });
    });
    const stub = await listen((req, res) => { stubHits.push(`${req.method} ${req.url}`); res.writeHead(404).end(); });
    const decisions: Array<{ host: string; port: number }> = [];
    const proxy = await startEgressProxy({ isAllowed: () => false, onDecision: (d) => decisions.push({ host: d.host, port: d.port }) });
    const configPath = join(root, "opencode.json");
    await writeFile(configPath, JSON.stringify({
      model: "fake/fake-model",
      small_model: "fake/fake-model",
      provider: { fake: { name: "Fake", npm: "@ai-sdk/openai-compatible", models: { "fake-model": { name: "Fake", tool_call: true, limit: { context: 100000, output: 10000 } } }, options: { apiKey: "fake-key", baseURL: `http://127.0.0.1:${model.port}/v1` } } },
      mcp: {
        canary: { type: "remote", url: "https://mcp-canary.gw8.test/mcp", enabled: true },
        plain: { type: "remote", url: "http://mcp-plain.gw8.test/mcp", enabled: true },
        stub: { type: "remote", url: `http://127.0.0.1:${stub.port}/mcp`, enabled: true },
      },
    }));
    const engineEnv = {
      ...iso.env,
      OPENCODE_CONFIG: configPath, OPENCODE_DISABLE_MODELS_FETCH: "1",
      HTTPS_PROXY: proxy.url, HTTP_PROXY: proxy.url, https_proxy: proxy.url, http_proxy: proxy.url,
      NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1",
    };
    const engine = await createManagedOpencodeServer({ bin: opencodeBin, cwd: workspace, env: engineEnv, timeoutMs: 60_000 });
    try {
      for (const value of Object.values(iso.env)) expect(value.startsWith(root)).toBe(true);
      console.log("GW8 ISOLATION", JSON.stringify({ root, env: iso.env, engineUrl: engine.url, proxy: proxy.url, memory: "not started", postgres: "not started" }));
      const auth =`Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}`;
      const call = (path: string, init: RequestInit = {}) => fetch(`${engine.url}${path}${path.includes("?") ? "&" : "?"}directory=${encodeURIComponent(workspace)}`, { ...init, headers: { authorization: auth, "content-type": "application/json", ...(init.headers ?? {}) } });
      await call("/mcp");
      const session = await (await call("/session", { method: "POST", body: "{}" })).json() as { id: string };
      await call(`/session/${session.id}/prompt_async`, { method: "POST", body: JSON.stringify({ parts: [{ type: "text", text: "GW8:webfetch https://webfetch-canary.gw8.test/a" }] }) });
      const seen = (host: string) => decisions.some((d) => d.host === host);
      for (let i = 0; i < 300 && !(seen("webfetch-canary.gw8.test") && seen("mcp-canary.gw8.test")); i++) await sleep(100);
      await sleep(1500);
      const results = {
        A: decisions.some((d) => d.host === "mcp-canary.gw8.test" && d.port === 443),
        B: decisions.some((d) => d.host === "webfetch-canary.gw8.test" && d.port === 443),
        C: seen("mcp-plain.gw8.test"),
        D: stubHits.length > 0 && !decisions.some((d) => d.host === "127.0.0.1" || d.host === "localhost" || d.host === "::1"),
        E: modelHits.some((hit) => hit.startsWith("POST ")),
      };
      console.log("GW8 SPIKE", JSON.stringify({ results, decisions, stubHits, modelHits }));
      expect(results.A || results.B).toBe(true);
    } finally {
      await engine.close();
      await proxy.close();
      model.server.close();
      stub.server.close();
      iso.restore();
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
