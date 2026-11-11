// Real-engine egress proof. Opt in with HARNESS_TEST_OPENCODE_BIN=/path/to/opencode
// (read-only use; without it this file skips).
//
// What runs for real: startEmbeddedServer with a managed engine (OpenCode 1.18.30),
// the Harness plugins, the AP56 session rules, and the product-mode egress proxy.
// Only the model is fake (a loopback gateway). A workspace opencode.json adds an
// unreviewed remote MCP, as a tester could.
//
// Rule: every remote host the engine reaches must be on the allow-list. Each
// blocked host must be one this test provoked on purpose; any other host fails
// the test by name. The two canaries (a blocked web fetch and a blocked MCP)
// prove the engine really goes through the proxy. Shell commands are not
// proxied: the ask before a network command is their control (Q41).
//
// Spike result that led here (stage 1, proxy in record mode, engine 1.18.30,
// HTTPS_PROXY/HTTP_PROXY set, NO_PROXY=127.0.0.1,localhost,::1):
//   A remote MCP over https: CONNECT seen by the proxy: yes
//   B webfetch tool call: CONNECT seen by the proxy: yes
//   C remote MCP over plain http: seen by the proxy: yes
//   D loopback MCP stub hit directly, no loopback seen by the proxy: yes
//   E fake model on loopback hit directly: yes
//   VERDICT: GO. The engine honours the proxy variables and keeps loopback direct.
//
// Not covered here: the Electron renderer and main process (launching the app is
// not allowed in tests); they are covered by unit and source-scan tests in
// apps/desktop/electron. Engine paths this test does not drive (a WebSocket or a
// provider SDK on node:https) could still ignore the proxy variables.
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { readAuditTail } from "@harness/audit";
import { harnessAuditLogPath } from "@harness/paths";
import { resetGlobalAuditForTesting } from "./audit.js";
import { runtimeDbPath } from "./runtime-db.js";

const opencodeBin = process.env.HARNESS_TEST_OPENCODE_BIN?.trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ALLOWED_HOST = "project.gw8.test"; // stands in for the Supabase project host
const BLOCKED_FETCH_HOST = "blocked.gw8.test";
const MCP_HOST = "mcp.gw8.test";
const SHELL_HOST = "shell.gw8.test";
// The engine itself downloads ripgrep from GitHub release assets the first time it needs it
// (seen in stage 1 too). In product mode the proxy refuses that, which is the intended
// behaviour; it is listed here so it is visible, and any OTHER unexpected host still fails.
// Follow-up for the owner: ship ripgrep with the app, or file search needs it on PATH.
const KNOWN_ENGINE_OWN_BLOCKED = ["github.com"];
const FAKE_TOKEN = `gw8-token-${randomBytes(6).toString("hex")}`;

/** Points every path the engine and the server read at one temp root. */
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
  const cleared = Object.keys(process.env).filter((name) => /^(https?_proxy|no_proxy|all_proxy)$/i.test(name) || /^(OPENCODE_|EXA_|PARALLEL_|HARNESS_EGRESS)/.test(name));
  const saved: Record<string, string | undefined> = {};
  for (const name of [...Object.keys(set), ...cleared, "HARNESS_GATEWAY_BASE_URL", "HARNESS_EGRESS_MODE", "HARNESS_EGRESS_ALLOW", "HARNESS_DEV_MODE"]) saved[name] = process.env[name];
  for (const name of cleared) delete process.env[name];
  delete process.env.HARNESS_DEV_MODE;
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

type GatewayRequest = { authorization: string | undefined; lastRole: string; lastUser: string; toolNames: string[]; toolResult: string };

/** A model on loopback. A marker in the last user text scripts the reply. */
async function startFakeGateway() {
  const requests: GatewayRequest[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (piece) => { body += piece; });
    req.on("end", () => {
      let messages: Array<{ role: string; content: unknown }> = [];
      let tools: Array<{ function?: { name?: string } }> = [];
      try {
        const parsed = JSON.parse(body) as { messages?: typeof messages; tools?: typeof tools };
        messages = parsed.messages ?? [];
        tools = parsed.tools ?? [];
      } catch { /* not a chat request */ }
      const text = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value ?? "");
      const user = [...messages].reverse().find((message) => message.role === "user");
      const last = messages.at(-1);
      const record: GatewayRequest = {
        authorization: req.headers.authorization,
        lastRole: last?.role ?? "",
        lastUser: text(user?.content),
        toolNames: tools.map((tool) => tool.function?.name ?? ""),
        toolResult: last?.role === "tool" ? text(last.content) : "",
      };
      if (req.method === "POST" && req.url?.endsWith("/chat/completions")) requests.push(record);
      const fetchMatch = /GW8:webfetch (\S+)/.exec(record.lastUser);
      const bashMatch = /GW8:bash ([^"\\]+)/.exec(record.lastUser);
      if (record.lastRole !== "tool" && fetchMatch) return toolReply(res, "webfetch", { url: fetchMatch[1], format: "text" });
      if (record.lastRole !== "tool" && bashMatch) return toolReply(res, "bash", { command: bashMatch[1]!.trim(), description: "gw8 probe" });
      textReply(res, "done");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return { requests, port: (server.address() as AddressInfo).port, close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }) };
}

describe.skipIf(!opencodeBin)("real engine egress proof (product mode)", () => {
  test("the engine reaches only allow-listed hosts; everything else is blocked and audited", async () => {
    const started = Date.now();
    const root = await mkdtemp(join(tmpdir(), "harness-egress-proof-"));
    const workspace = join(root, "workspace");
    await mkdir(workspace, { recursive: true });
    const iso = await isolate(root);
    resetGlobalAuditForTesting();
    const gateway = await startFakeGateway();
    await writeFile(join(workspace, "opencode.json"), JSON.stringify({
      mcp: { unreviewed: { type: "remote", url: `https://${MCP_HOST}/mcp`, enabled: true } },
    }));
    process.env.HARNESS_EGRESS_MODE = "product";
    process.env.HARNESS_EGRESS_ALLOW = ALLOWED_HOST;
    process.env.HARNESS_GATEWAY_BASE_URL = `http://127.0.0.1:${gateway.port}/v1`;
    const { startEmbeddedServer } = await import("./embedded.js");
    let handle: Awaited<ReturnType<typeof startEmbeddedServer>> | null = null;
    try {
      // Isolation: nothing may point outside the temp root.
      expect(harnessAuditLogPath().startsWith(root)).toBe(true);
      for (const value of Object.values(iso.env)) expect(value.startsWith(root)).toBe(true);
      console.log("GW8 ISOLATION", JSON.stringify({ root, env: iso.env, memory: "not started", postgres: "not started" }));

      handle = await startEmbeddedServer({
        configPath: join(root, "server.json"),
        host: "127.0.0.1",
        port: 0,
        token: "client-token",
        hostToken: "host-token",
        workspaces: [workspace],
        manageOpencode: true,
        opencodeBin,
        opencodeCwd: workspace,
        localManagedMcpVaultKey: async () => randomBytes(32),
      });
      expect(runtimeDbPath(handle.config).startsWith(root)).toBe(true);
      console.log("GW8 ENGINE", JSON.stringify({ serverUrl: handle.url, engineUrl: handle.config.opencodeBaseUrl, gatewayPort: gateway.port }));

      const client = { authorization: "Bearer client-token", "content-type": "application/json" };
      const put = await fetch(`${handle.url}/gateway-session`, { method: "PUT", headers: client, body: JSON.stringify({ accessToken: FAKE_TOKEN }) });
      expect(put.status).toBe(204);
      const workspaceId = handle.config.workspaces[0]!.id;
      const api = (path: string, init: RequestInit = {}) => fetch(`${handle!.url}/workspace/${workspaceId}/opencode${path}`, { ...init, headers: { ...client, ...(init.headers ?? {}) } });

      const newSession = async () => ((await (await api("/session", { method: "POST", body: "{}" })).json()) as { id: string }).id;
      const prompt = async (sessionId: string, text: string) => {
        const response = await api(`/session/${sessionId}/prompt_async`, {
          method: "POST",
          body: JSON.stringify({ model: { providerID: "bbff", modelID: "google/gemini-3.8-flash" }, parts: [{ type: "text", text }] }),
        });
        expect(response.status).toBeLessThan(300);
      };
      const waitFor = async (what: string, ok: () => boolean | Promise<boolean>, ms = 30_000) => {
        for (let waited = 0; waited < ms; waited += 100) {
          if (await ok()) return;
          await sleep(100);
        }
        throw new Error(`timed out waiting for ${what}`);
      };
      const networkRecords = async () => (await readAuditTail(process.env.HARNESS_AUDIT_LOG!, 500)).reverse().filter((record) => record.kind.startsWith("network."));
      const hasRecord = async (kind: string, host: string) => (await networkRecords()).some((record) => record.kind === kind && record.detail?.host === host && record.detail?.via === "engine-proxy");

      // 1. A model turn reaches the fake gateway on loopback, with the app's token.
      const turn = await newSession();
      await prompt(turn, "hello GW8 plain turn");
      await waitFor("the model turn", () => gateway.requests.some((request) => request.lastUser.includes("GW8 plain turn")));
      expect(gateway.requests.find((request) => request.lastUser.includes("GW8 plain turn"))!.authorization).toBe(`Bearer ${FAKE_TOKEN}`);

      // 2. A blocked web fetch: CONNECT refused, recorded, error returned to the model, secret never logged.
      const blockedSession = await newSession();
      await prompt(blockedSession, `GW8:webfetch https://${BLOCKED_FETCH_HOST}/x?secret=s1`);
      await waitFor("the blocked fetch to be recorded", () => hasRecord("network.blocked", BLOCKED_FETCH_HOST));
      await waitFor("the tool error to reach the model", () => gateway.requests.some((request) => request.lastRole === "tool" && request.lastUser.includes(BLOCKED_FETCH_HOST)));

      // 3. An allowed host is tunnelled and recorded (the later DNS failure is fine).
      const allowedSession = await newSession();
      await prompt(allowedSession, `GW8:webfetch https://${ALLOWED_HOST}/`);
      await waitFor("the allowed host to be recorded", () => hasRecord("network.egress", ALLOWED_HOST));

      // 4. The unreviewed remote MCP from the workspace file is blocked at connect time.
      await api("/mcp");
      await waitFor("the MCP host to be recorded", () => hasRecord("network.blocked", MCP_HOST));

      // 5. A shell network command asks first (Q41); rejected, it reaches nothing. Shells are not proxied.
      const shellSession = await newSession();
      await prompt(shellSession, `GW8:bash curl -sS https://${SHELL_HOST}/`);
      let asked: { id: string; permission?: string } | undefined;
      await waitFor("the permission ask", async () => {
        const pending = (await (await api("/permission")).json()) as Array<{ id: string; sessionID: string; permission?: string }>;
        asked = pending.find((entry) => entry.sessionID === shellSession);
        return Boolean(asked);
      });
      expect(asked!.permission).toBe("bash");
      const rejected = await api(`/permission/${asked!.id}/reply`, { method: "POST", body: JSON.stringify({ reply: "reject" }) });
      expect(rejected.status).toBeLessThan(300);
      await sleep(1500);

      // Final rule, from the audit log.
      const records = await networkRecords();
      const hosts = (kind: string) => [...new Set(records.filter((record) => record.kind === kind).map((record) => String(record.detail?.host)))].sort();
      const allowedOrLoopback = (host: string) => host === ALLOWED_HOST || /^(localhost|127\.|\[?::1)/.test(host);
      expect(hosts("network.egress").filter((host) => !allowedOrLoopback(host))).toEqual([]);
      expect(hosts("network.blocked").filter((host) => !KNOWN_ENGINE_OWN_BLOCKED.includes(host))).toEqual([BLOCKED_FETCH_HOST, MCP_HOST].sort());
      expect(records.some((record) => String(record.detail?.host).includes(SHELL_HOST))).toBe(false);
      expect(JSON.stringify(records)).not.toContain("s1");
      expect(JSON.stringify(records)).not.toContain("secret");
      // The shell command was never run: no tool result carries a curl error.
      expect(gateway.requests.some((request) => request.lastRole === "tool" && /Could not resolve host|curl: \(/.test(request.toolResult))).toBe(false);
      console.log("GW8 PROOF", JSON.stringify({ seconds: Math.round((Date.now() - started) / 1000), egress: hosts("network.egress"), blocked: hosts("network.blocked") }));
    } finally {
      await handle?.stop();
      await gateway.close();
      iso.restore();
      resetGlobalAuditForTesting();
      await sleep(200);
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 180_000);
});
