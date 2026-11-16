import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readAuditTail } from "@harness/audit";
import { resetGlobalAuditForTesting } from "./audit.js";
import {
  AUTO_MODE_DELETE_BASH_VERBS,
  AUTO_MODE_NETWORK_BASH_VERBS,
  AUTO_MODE_PUBLISH_BASH_VERBS,
  AUTO_MODE_TOOL_DELETE_WORDS,
  AUTO_MODE_TOOL_MONEY_WORDS,
  AUTO_MODE_TTL_MS,
  autoModeStore,
  classifyAutoModeRequest,
  createAutoModeStore,
  type AutoModeStopReason,
  type AutoModeStore,
  type AutoModeVerdict,
} from "./auto-mode.js";
import type { EnginePoolConnection } from "./engine-pool.js";
import { startPermissionAuditRecorder } from "./permission-audit.js";
import { onServerEvent, type ServerEvent } from "./server-events.js";
import { buildRiskRules, RISKY_BASH_VERBS } from "./tool-risk.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const DIRECTORY = "/tmp/auto-mode-workspace";
const WORKSPACE_ID = "ws_auto";

const cleanups: Array<() => void | Promise<void>> = [];
const savedEnv = {
  HARNESS_RUNTIME_DB: process.env.HARNESS_RUNTIME_DB,
  HARNESS_AUDIT_LOG: process.env.HARNESS_AUDIT_LOG,
  HARNESS_TOKEN_STORE: process.env.HARNESS_TOKEN_STORE,
  HARNESS_DATA_DIR: process.env.HARNESS_DATA_DIR,
  HARNESS_ENV_STORE: process.env.HARNESS_ENV_STORE,
};

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetGlobalAuditForTesting();
});

/** Throwaway data dirs and audit log for one test. */
async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), "harness-auto-mode-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined));
  process.env.HARNESS_RUNTIME_DB = join(root, "runtime.sqlite");
  process.env.HARNESS_AUDIT_LOG = join(root, "audit.log");
  process.env.HARNESS_TOKEN_STORE = join(root, "tokens.json");
  process.env.HARNESS_DATA_DIR = join(root, "data");
  process.env.HARNESS_ENV_STORE = join(root, "env.json");
  resetGlobalAuditForTesting();
  return { root, auditLogPath: join(root, "audit.log") };
}

async function settle(predicate: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await Bun.sleep(20);
  }
  return await predicate();
}

// readAuditTail is newest first; tests read oldest first.
const audit = async (path: string, kind: string) => (await readAuditTail(path, 200)).reverse().filter((record) => record.kind === kind);

describe("auto mode classifier", () => {
  const approve: AutoModeVerdict = { approve: true };
  const stop = (reason: AutoModeStopReason): AutoModeVerdict => ({ approve: false, reason });
  const rows: Array<[permission: string, pattern: string, expected: AutoModeVerdict]> = [
    // bash the owner wants answered
    ["bash", "curl https://x", approve],
    ["bash", "CURL http://x", approve],
    ["bash", "wget https://example.test/file.tgz", approve],
    ["bash", "Invoke-WebRequest https://x -OutFile y", approve],
    ["bash", "git add .", approve],
    ["bash", "git commit -m 'save work'", approve],
    ["bash", "git status", approve],
    ["bash", "git pull", approve],
    ["bash", "npm install lodash", approve],
    ["bash", "pnpm install", approve],
    ["bash", "python script.py", approve],
    ["bash", "node build.js", approve],
    ["bash", "ls -la", approve],
    ["bash", "mkdir dist", approve],
    ["bash", "ssh host uptime", approve],
    // delete class, including case variants and every separator form
    ["bash", "rm -rf x", stop("delete")],
    ["bash", "RM -rf x", stop("delete")],
    ["bash", "Remove-Item f", stop("delete")],
    ["bash", "REMOVE-ITEM f", stop("delete")],
    ["bash", "Remove-ItemProperty -Path HKCU:\\x -Name y", stop("delete")],
    ["bash", "del /q file.txt", stop("delete")],
    ["bash", "cmd /c del /f x", stop("delete")],
    ["bash", "erase x", stop("delete")],
    ["bash", "rd /s /q build", stop("delete")],
    ["bash", "rmdir build", stop("delete")],
    ["bash", "shred -u secret", stop("delete")],
    ["bash", "format C:", stop("delete")],
    ["bash", "mkfs.ext4 /dev/sdb", stop("delete")],
    ["bash", "dd if=/dev/zero of=/dev/sda", stop("delete")],
    ["bash", "git clean -fdx", stop("delete")],
    ["bash", "git reset --hard HEAD~1", stop("delete")],
    ["bash", "git branch -D feature", stop("delete")],
    ["bash", "kubectl delete pod x", stop("delete")],
    ["bash", "find . -name '*.tmp' -delete", stop("delete")],
    ["bash", "rsync -a --delete src/ dst/", stop("delete")],
    ["bash", "echo hi && rm x", stop("delete")],
    ["bash", "ls;rm -rf /", stop("delete")],
    ["bash", "/bin/rm -rf x", stop("delete")],
    ["bash", "C:\\tools\\rm.exe x", stop("delete")],
    ["bash", 'bash -c "rm -rf x"', stop("delete")],
    ["bash", "echo $(rm x)", stop("delete")],
    ["bash", "echo ok\nrm -rf x", stop("delete")],
    ["bash", "sudo rm -rf /var/tmp/x", stop("delete")],
    // publish / send-out class
    ["bash", "git push", stop("publish")],
    ["bash", "GIT PUSH origin main", stop("publish")],
    ["bash", "npm publish", stop("publish")],
    ["bash", "pnpm publish --access public", stop("publish")],
    ["bash", "yarn publish", stop("publish")],
    ["bash", "bun publish", stop("publish")],
    ["bash", "twine upload dist/*", stop("publish")],
    ["bash", "docker push registry.test/img", stop("publish")],
    ["bash", "gh pr create", stop("publish")],
    ["bash", "sendmail a@example.test", stop("publish")],
    ["bash", "mail -s hi a@example.test", stop("publish")],
    // plugin / MCP tools
    ["notes_ping", "*", approve],
    ["calendar_create_event", "*", approve],
    ["notes_send_note", "*", approve],
    ["slack_send_message", "*", approve],
    ["github_list_issues", "*", approve],
    ["harness-cloud_get_skill", "*", approve],
    ["shop_buy_item", "*", stop("money")],
    ["stripeRefund", "*", stop("money")],
    ["stripe_create_payment_intent", "*", stop("money")],
    ["bank_send_money", "*", stop("money")],
    ["paypal_payouts", "*", stop("money")],
    ["store_checkout", "*", stop("money")],
    ["calendar_cancel_event", "*", stop("money")],
    ["files-delete", "*", stop("delete")],
    ["files_delete_file", "*", stop("delete")],
    ["drive_removeFile", "*", stop("delete")],
    ["db_drop_table", "*", stop("delete")],
    ["HTTPDelete", "*", stop("delete")],
    // engine built-ins and unknown keys keep asking
    ["external_directory", "/etc/*", stop("not_auto_class")],
    ["doom_loop", "*", stop("not_auto_class")],
    ["question", "*", stop("not_auto_class")],
    ["read", ".env", stop("not_auto_class")],
    ["edit", "src/a.ts", stop("not_auto_class")],
    ["apply_patch", "*", stop("not_auto_class")],
    ["webfetch", "https://x", stop("not_auto_class")],
    ["task", "*", stop("not_auto_class")],
    ["foo", "*", stop("not_auto_class")],
  ];

  test(`table of ${rows.length} requests`, () => {
    expect(rows.length).toBeGreaterThanOrEqual(40);
    const wrong = rows.filter(([permission, pattern, expected]) => !Bun.deepEquals(classifyAutoModeRequest(permission, [pattern]), expected));
    expect(wrong).toEqual([]);
  });

  test("external directory patterns all pass the path policy or keep asking", () => {
    expect(classifyAutoModeRequest("external_directory", ["C:\\Users\\GHOST\\Downloads\\*"])).toEqual(approve);
    expect(classifyAutoModeRequest("external_directory", ["C:\\Users\\GHOST\\Downloads\\*", "/etc/*"])).toEqual(stop("not_auto_class"));
    expect(classifyAutoModeRequest("external_directory", [])).toEqual(stop("not_auto_class"));
  });

  test("bash checks every pattern and the full command text, and fails closed on nothing or too much to check", () => {
    expect(classifyAutoModeRequest("bash", ["git status", "rm -rf x"])).toEqual(stop("delete"));
    expect(classifyAutoModeRequest("bash", ["git status"], "git status; rm -rf x")).toEqual(stop("delete"));
    expect(classifyAutoModeRequest("bash", [])).toEqual(stop("not_auto_class"));
    expect(classifyAutoModeRequest("bash", ["   "])).toEqual(stop("not_auto_class"));
    expect(classifyAutoModeRequest("bash", [`echo ${"a".repeat(20_000)}`])).toEqual(stop("not_auto_class"));
  });

  test("the shared risky bash list is split into network, publish and delete with nothing left over", () => {
    const network: readonly string[] = AUTO_MODE_NETWORK_BASH_VERBS;
    const publish: readonly string[] = AUTO_MODE_PUBLISH_BASH_VERBS;
    for (const verb of RISKY_BASH_VERBS) {
      const classes = [network.includes(verb), publish.includes(verb), AUTO_MODE_DELETE_BASH_VERBS.includes(verb)].filter(Boolean);
      expect(classes).toHaveLength(1);
    }
    expect(AUTO_MODE_DELETE_BASH_VERBS.filter((verb) => (RISKY_BASH_VERBS as readonly string[]).includes(verb))).toEqual([
      "rm", "rmdir", "del", "erase", "rd", "Remove-Item", "shred", "format", "mkfs", "dd",
      "git clean", "git reset --hard", "git branch -D", "kubectl delete",
    ]);
  });

  test("every delete-kind verb stops in plain, upper-case and chained form", () => {
    for (const verb of AUTO_MODE_DELETE_BASH_VERBS) {
      for (const command of [`${verb} target`, `${verb.toUpperCase()} target`, `echo ok && ${verb} target`]) {
        expect({ command, verdict: classifyAutoModeRequest("bash", [command]) }).toEqual({ command, verdict: stop("delete") });
      }
    }
  });

  test("every publish verb stops and every network verb is answered", () => {
    for (const verb of AUTO_MODE_PUBLISH_BASH_VERBS) {
      expect({ verb, verdict: classifyAutoModeRequest("bash", [`${verb} target`]) }).toEqual({ verb, verdict: stop("publish") });
    }
    for (const verb of AUTO_MODE_NETWORK_BASH_VERBS) {
      expect({ verb, verdict: classifyAutoModeRequest("bash", [`${verb} https://example.test`]) }).toEqual({ verb, verdict: approve });
    }
  });

  test("every tool word stops in snake, kebab, camel and plural form", () => {
    const camel = (word: string) => word.split("_").map((part) => part[0]!.toUpperCase() + part.slice(1)).join("");
    for (const [words, reason] of [[AUTO_MODE_TOOL_DELETE_WORDS, "delete"], [AUTO_MODE_TOOL_MONEY_WORDS, "money"]] as const) {
      for (const word of words) {
        for (const tool of [`svc_${word}_item`, `svc-${word.replace("_", "-")}`, `svc_do${camel(word)}Now`, `svc_${word}s`]) {
          expect({ tool, verdict: classifyAutoModeRequest(tool, ["*"]) }).toEqual({ tool, verdict: stop(reason) });
        }
      }
    }
  });
});

describe("auto mode store", () => {
  test("on, off, and a different session is unaffected", () => {
    const store = createAutoModeStore({ now: () => 1_000 });
    expect(store.get("ses_a")).toBeNull();
    expect(store.enable("ses_a")).toEqual({ enabledAt: 1_000, expiresAt: 1_000 + AUTO_MODE_TTL_MS });
    expect(store.get("ses_a")).toEqual({ enabledAt: 1_000, expiresAt: 1_000 + AUTO_MODE_TTL_MS });
    expect(store.get("ses_b")).toBeNull();
    expect(store.disable("ses_a")).toBe(true);
    expect(store.disable("ses_a")).toBe(false);
    expect(store.get("ses_a")).toBeNull();
  });

  test("expires after 8 hours, checked on every read", () => {
    let now = 0;
    const store = createAutoModeStore({ now: () => now });
    store.enable("ses_ttl");
    now = AUTO_MODE_TTL_MS - 1;
    expect(store.get("ses_ttl")).not.toBeNull();
    now = AUTO_MODE_TTL_MS;
    expect(store.get("ses_ttl")).toBeNull();
    now += 1;
    expect(store.get("ses_ttl")).toBeNull();
  });

  test("is capped, dropping the oldest session", () => {
    const store = createAutoModeStore({ maxSessions: 2 });
    store.enable("ses_1");
    store.enable("ses_2");
    store.enable("ses_1"); // refreshed: ses_2 is now the oldest
    store.enable("ses_3");
    expect([store.get("ses_1") !== null, store.get("ses_2") !== null, store.get("ses_3") !== null]).toEqual([true, false, true]);
  });

  test("tells listeners about each enable", () => {
    const store = createAutoModeStore();
    const seen: string[] = [];
    const off = store.onEnabled((sessionId) => seen.push(sessionId));
    store.enable("ses_x");
    off();
    store.enable("ses_y");
    expect(seen).toEqual(["ses_x"]);
  });

  test("decide answers approve and unattended-refuse asks, leaves the rest", () => {
    const store = createAutoModeStore();
    const ask = (id: string, sessionId: string, command: string) => ({ id, sessionId, permission: "bash", patterns: [command] });
    expect(store.decide(ask("r_off", "ses_off", "ls"))).toEqual({ action: "leave", reason: "off" });
    store.enable("ses_attended");
    store.enable("ses_unattended", { unattended: true });
    expect(store.decide(ask("r_safe", "ses_attended", "ls"))).toEqual({ action: "approve" });
    expect(store.decide(ask("r_delete", "ses_attended", "rm -rf build"))).toEqual({ action: "leave", reason: "delete" });
    expect(store.decide(ask("r_unattended_delete", "ses_unattended", "rm -rf build"))).toEqual({ action: "refuse", reason: "delete" });
    expect(store.decide(ask("r_unattended_safe", "ses_unattended", "ls"))).toEqual({ action: "approve" });
  });

  test("a second decide for the same id returns the first answer even after auto mode is turned off", () => {
    const store = createAutoModeStore();
    const request = { id: "r_once", sessionId: "ses_a", permission: "bash", patterns: ["ls"] };
    store.enable("ses_a");
    const first = store.decide(request);
    expect(first).toEqual({ action: "approve" });
    store.disable("ses_a");
    expect(store.decide(request)).toEqual(first);
  });
});

interface ReplyRecord {
  requestId: string;
  directory: string | null;
  body: unknown;
}

/** A stand-in engine: one scripted /global/event stream, a pending list per directory, and a reply recorder. */
function fakeEngine() {
  const replies: ReplyRecord[] = [];
  const state = { replyStatus: 200, pending: new Map<string, unknown[]>() };
  let push: ((frame: unknown) => void) | null = null;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/global/event") {
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            push = (frame) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ payload: { type: "server.connected", properties: {} } })}\n\n`));
          },
          cancel() {
            push = null;
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      if (request.method === "GET" && url.pathname === "/permission") {
        return Response.json(state.pending.get(url.searchParams.get("directory") ?? "") ?? []);
      }
      const reply = url.pathname.match(/^\/permission\/([^/]+)\/reply$/);
      if (request.method === "POST" && reply) {
        replies.push({ requestId: decodeURIComponent(reply[1] ?? ""), directory: url.searchParams.get("directory"), body: await request.json() });
        return new Response(state.replyStatus === 200 ? "true" : "nope", { status: state.replyStatus });
      }
      return new Response("not found", { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  const connection: EnginePoolConnection = {
    generationId: "gen_1",
    role: "primary",
    baseUrl: `http://127.0.0.1:${server.port}`,
    username: "probe",
    password: "probe",
  };
  return {
    connection,
    replies,
    state,
    attached: () => settle(() => push !== null),
    emit: async (event: Record<string, unknown>, directory = DIRECTORY) => {
      if (!(await settle(() => push !== null))) throw new Error("no event stream attached");
      push!({ directory, payload: event });
    },
  };
}

function asked(id: string, sessionID: string, permission: string, patterns: string[], metadata: Record<string, unknown> = {}) {
  return { id, sessionID, permission, patterns, metadata, always: [] };
}

function startRecorder(engine: ReturnType<typeof fakeEngine>, extra: { autoMode?: AutoModeStore; warnings?: string[] } = {}) {
  const recorder = startPermissionAuditRecorder({
    config: { workspaces: [] } as unknown as ServerConfig,
    primary: () => engine.connection,
    workspaceIdForDirectory: async (directory) => (directory === DIRECTORY ? WORKSPACE_ID : null),
    directories: () => [DIRECTORY],
    reconnectMs: 50,
    autoModeRetryMs: 50,
    autoMode: extra.autoMode,
    logger: { log: (_level, message, attributes) => extra.warnings?.push(JSON.stringify({ message, attributes })) },
  });
  cleanups.push(recorder.stop);
  return recorder;
}

describe("permission recorder in auto mode", () => {
  test("answers an approvable ask once, with the directory, and audits it", async () => {
    const { auditLogPath } = await sandbox();
    const engine = fakeEngine();
    const store = createAutoModeStore();
    store.enable("ses_on");
    startRecorder(engine, { autoMode: store });

    await engine.emit({ type: "permission.asked", properties: asked("per_curl", "ses_on", "bash", ["curl https://x"], { command: "curl https://x" }) });
    expect(await settle(() => engine.replies.length === 1)).toBe(true);
    expect(engine.replies[0]).toEqual({ requestId: "per_curl", directory: DIRECTORY, body: { reply: "once" } });

    expect(await settle(async () => (await audit(auditLogPath, "permission.auto_approved")).length === 1)).toBe(true);
    const [approved] = await audit(auditLogPath, "permission.auto_approved");
    expect(approved).toMatchObject({
      actor: "harness",
      subject: "per_curl",
      detail: { sessionId: "ses_on", permission: "bash", pattern: "curl https://x", workspaceId: WORKSPACE_ID },
    });

    // The engine's replied event for it is attributed to Harness, not the user.
    await engine.emit({ type: "permission.replied", properties: { sessionID: "ses_on", requestID: "per_curl", reply: "once" } });
    expect(await settle(async () => (await audit(auditLogPath, "permission.replied")).length === 1)).toBe(true);
    expect((await audit(auditLogPath, "permission.replied"))[0]?.actor).toBe("harness");

    await engine.emit({ type: "permission.asked", properties: asked("per_mcp", "ses_on", "notes_ping", ["*"]) });
    expect(await settle(() => engine.replies.length === 2)).toBe(true);
    await Bun.sleep(100);
    expect(engine.replies.map((reply) => reply.requestId)).toEqual(["per_curl", "per_mcp"]);
  });

  test("never answers a session without auto mode, nor an expired one", async () => {
    const { auditLogPath } = await sandbox();
    const engine = fakeEngine();
    let now = 0;
    const store = createAutoModeStore({ now: () => now });
    store.enable("ses_expiring");
    startRecorder(engine, { autoMode: store });

    await engine.emit({ type: "permission.asked", properties: asked("per_other", "ses_off", "bash", ["curl https://x"]) });
    now = AUTO_MODE_TTL_MS;
    await engine.emit({ type: "permission.asked", properties: asked("per_late", "ses_expiring", "bash", ["curl https://x"]) });
    expect(await settle(async () => (await audit(auditLogPath, "permission.asked")).length === 2)).toBe(true);
    await Bun.sleep(150);
    expect(engine.replies).toEqual([]);
    expect(await audit(auditLogPath, "permission.auto_approved")).toEqual([]);
    expect(await audit(auditLogPath, "permission.auto_skipped")).toEqual([]);
  });

  test("leaves a hard stop for the user and audits the skip once", async () => {
    const { auditLogPath } = await sandbox();
    const engine = fakeEngine();
    const store = createAutoModeStore();
    store.enable("ses_stop");
    startRecorder(engine, { autoMode: store });

    const rm = asked("per_rm", "ses_stop", "bash", ["rm -rf x"], { command: "rm -rf x" });
    await engine.emit({ type: "permission.asked", properties: rm });
    await engine.emit({ type: "permission.asked", properties: asked("per_buy", "ses_stop", "shop_buy_item", ["*"]) });
    expect(await settle(async () => (await audit(auditLogPath, "permission.auto_skipped")).length === 2)).toBe(true);

    // The same request seen again (reconnect list, or turning auto mode on again) is not classified twice.
    engine.state.pending.set(DIRECTORY, [rm]);
    store.enable("ses_stop");
    await Bun.sleep(200);
    expect(engine.replies).toEqual([]);
    const skipped = await audit(auditLogPath, "permission.auto_skipped");
    expect(skipped.map((record) => [record.subject, record.detail?.reason])).toEqual([["per_rm", "delete"], ["per_buy", "money"]]);
    expect(skipped[0]?.detail).toMatchObject({ sessionId: "ses_stop", permission: "bash", pattern: "rm -rf x", workspaceId: WORKSPACE_ID });
  });

  test("a failed reply does not throw, retries once, logs fixed text and leaves the card", async () => {
    const { auditLogPath } = await sandbox();
    const engine = fakeEngine();
    engine.state.replyStatus = 500;
    const store = createAutoModeStore();
    store.enable("ses_fail");
    const warnings: string[] = [];
    startRecorder(engine, { autoMode: store, warnings });

    const failures: ServerEvent[] = [];
    cleanups.push(onServerEvent((event) => failures.push(event)));

    await engine.emit({ type: "permission.asked", properties: asked("per_fail_secret", "ses_fail", "bash", ["curl https://secret.test"]) });
    expect(await settle(() => warnings.length === 1)).toBe(true);
    await Bun.sleep(300);
    expect(failures).toEqual([{ type: "harness.permission.auto_answer_failed", properties: { sessionID: "ses_fail", requestID: "per_fail_secret" } }]);
    expect(store.decide({ id: "per_fail_secret", sessionId: "ses_fail", permission: "bash", patterns: ["curl https://secret.test"] }))
      .toEqual({ action: "leave", reason: "reply_failed" });
    expect(engine.replies).toHaveLength(2);
    expect(warnings[0]).not.toContain("secret");
    expect(warnings[0]).not.toContain("per_fail");
    expect(await audit(auditLogPath, "permission.auto_approved")).toEqual([]);

    // The stream is still being followed.
    await engine.emit({ type: "permission.asked", properties: asked("per_after", "ses_other", "bash", ["ls"]) });
    expect(await settle(async () => (await audit(auditLogPath, "permission.asked")).some((record) => record.subject === "per_after"))).toBe(true);
    expect(engine.replies).toHaveLength(2);
  });

  test("answers requests that were already waiting when the stream connects and when auto mode is turned on", async () => {
    await sandbox();
    const engine = fakeEngine();
    const store = createAutoModeStore();
    store.enable("ses_waiting");
    engine.state.pending.set(DIRECTORY, [
      asked("per_waiting", "ses_waiting", "bash", ["curl https://x"]),
      asked("per_not_auto", "ses_plain", "bash", ["curl https://x"]),
    ]);
    startRecorder(engine, { autoMode: store });
    expect(await settle(() => engine.replies.length === 1)).toBe(true);
    expect(engine.replies[0]).toEqual({ requestId: "per_waiting", directory: DIRECTORY, body: { reply: "once" } });

    engine.state.pending.set(DIRECTORY, [asked("per_not_auto", "ses_plain", "bash", ["curl https://x"])]);
    store.enable("ses_plain");
    expect(await settle(() => engine.replies.length === 2)).toBe(true);
    expect(engine.replies[1]?.requestId).toBe("per_not_auto");
  });
});

const CLIENT_TOKEN = "owt_auto_mode_client";
const HOST_TOKEN = "owt_auto_mode_host";

async function startAutoModeServer(baseUrl?: string) {
  const { root, auditLogPath } = await sandbox();
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    configPath: join(root, "server.json"),
    token: CLIENT_TOKEN,
    hostToken: HOST_TOKEN,
    approval: { mode: "auto", timeoutMs: 1_000 },
    corsOrigins: ["*"],
    workspaces: [{ id: "ws_1", name: "Workspace", path: root, preset: "starter", workspaceType: "local", ...(baseUrl ? { baseUrl } : {}) }],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  const server = await startServer(config);
  cleanups.push(() => server.stop());
  const origin = `http://127.0.0.1:${server.port}`;
  const headers = { authorization: `Bearer ${CLIENT_TOKEN}`, "content-type": "application/json" };
  return { origin, headers, auditLogPath };
}

describe("session auto mode routes", () => {
  test("GET, PUT and DELETE turn one session on and off, audited", async () => {
    const { origin, headers, auditLogPath } = await startAutoModeServer();
    cleanups.push(() => void autoModeStore.disable("ses_route"));
    const url = `${origin}/session-auto-mode/ses_route`;
    const put = (body: unknown) => fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });

    expect((await fetch(url)).status).toBe(401);
    expect(await (await fetch(url, { headers })).json()).toEqual({ enabled: false, expiresAt: null });

    const before = Date.now();
    const on = await put({ enabled: true });
    expect(on.status).toBe(200);
    const state = await on.json();
    expect(state.enabled).toBe(true);
    expect(state.expiresAt).toBeGreaterThanOrEqual(before + AUTO_MODE_TTL_MS);
    expect(state.expiresAt).toBeLessThanOrEqual(Date.now() + AUTO_MODE_TTL_MS);
    expect(await (await fetch(url, { headers })).json()).toEqual(state);
    expect(await (await fetch(`${origin}/session-auto-mode/ses_route_other`, { headers })).json()).toEqual({ enabled: false, expiresAt: null });

    expect(await (await put({ enabled: false })).json()).toEqual({ enabled: false, expiresAt: null });
    expect(await (await put({ enabled: true })).json()).toMatchObject({ enabled: true });
    const off = await fetch(url, { method: "DELETE", headers });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ enabled: false, expiresAt: null });

    // Audit appends are asynchronous.
    const toggles = async () => (await readAuditTail(auditLogPath, 50)).reverse().filter((record) => record.kind.startsWith("auto_mode."));
    expect(await settle(async () => (await toggles()).length === 4)).toBe(true);
    const records = await toggles();
    expect(records.map((record) => [record.kind, record.actor, record.detail?.sessionId]))
      .toEqual([["auto_mode.on", "user", "ses_route"], ["auto_mode.off", "user", "ses_route"], ["auto_mode.on", "user", "ses_route"], ["auto_mode.off", "user", "ses_route"]]);
    expect(records[0]?.detail?.expiresAt).toBe(state.expiresAt);
  });

  test("rejects bad session ids and bodies with 400", async () => {
    const { origin, headers } = await startAutoModeServer();
    for (const id of ["bad%20id", "a".repeat(201), "ses%2Fx", "ses.x", "ses%00"]) {
      expect({ id, status: (await fetch(`${origin}/session-auto-mode/${id}`, { headers })).status }).toEqual({ id, status: 400 });
      expect({ id, status: (await fetch(`${origin}/session-auto-mode/${id}`, { method: "PUT", headers, body: '{"enabled":true}' })).status }).toEqual({ id, status: 400 });
    }
    expect((await fetch(`${origin}/session-auto-mode/${"a".repeat(200)}`, { headers })).status).toBe(200);
    for (const body of ['{"enabled":"yes"}', "{}", "[]", "null", "not json"]) {
      expect({ body, status: (await fetch(`${origin}/session-auto-mode/ses_body`, { method: "PUT", headers, body })).status }).toEqual({ body, status: 400 });
    }
    expect(autoModeStore.get("ses_body")).toBeNull();
  });

  test("a viewer token may read but not change auto mode", async () => {
    const { origin, headers } = await startAutoModeServer();
    cleanups.push(() => void autoModeStore.disable("ses_viewer"));
    const issued = await (await fetch(`${origin}/tokens`, {
      method: "POST",
      headers: { "x-harness-host-token": HOST_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ scope: "viewer", label: "viewer" }),
    })).json();
    const viewer = { ...headers, authorization: `Bearer ${issued.token}` };
    const url = `${origin}/session-auto-mode/ses_viewer`;

    expect((await fetch(url, { headers: viewer })).status).toBe(200);
    expect((await fetch(url, { method: "PUT", headers: viewer, body: '{"enabled":true}' })).status).toBe(403);
    expect(autoModeStore.get("ses_viewer")).toBeNull();

    await fetch(url, { method: "PUT", headers, body: '{"enabled":true}' });
    expect((await fetch(url, { method: "DELETE", headers: viewer })).status).toBe(403);
    expect((await fetch(url, { method: "PUT", headers: viewer, body: '{"enabled":false}' })).status).toBe(403);
    expect(autoModeStore.get("ses_viewer")).not.toBeNull();
  });

  test("the route turns on the process store the recorder reads", async () => {
    const { origin, headers, auditLogPath } = await startAutoModeServer();
    cleanups.push(() => void autoModeStore.disable("ses_wired"));
    const engine = fakeEngine();
    startRecorder(engine);
    await engine.attached();

    await engine.emit({ type: "permission.asked", properties: asked("per_before", "ses_wired", "bash", ["curl https://x"]) });
    expect(await settle(async () => (await audit(auditLogPath, "permission.asked")).length === 1)).toBe(true);
    expect(engine.replies).toEqual([]);

    await fetch(`${origin}/session-auto-mode/ses_wired`, { method: "PUT", headers, body: '{"enabled":true}' });
    await engine.emit({ type: "permission.asked", properties: asked("per_after", "ses_wired", "bash", ["curl https://x"]) });
    expect(await settle(() => engine.replies.length === 1)).toBe(true);
    expect(engine.replies[0]).toMatchObject({ requestId: "per_after", body: { reply: "once" } });

    await fetch(`${origin}/session-auto-mode/ses_wired`, { method: "DELETE", headers });
    await engine.emit({ type: "permission.asked", properties: asked("per_off", "ses_wired", "bash", ["curl https://x"]) });
    expect(await settle(async () => (await audit(auditLogPath, "permission.asked")).length === 3)).toBe(true);
    await Bun.sleep(150);
    expect(engine.replies).toHaveLength(1);
  });

  test("auto mode does not loosen the client gate: always is refused, session rules are stripped, run-everything is refused", async () => {
    const requests: Array<{ method: string; pathname: string; body: unknown }> = [];
    const opencode = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const text = request.method === "GET" ? "" : await request.text();
        requests.push({ method: request.method, pathname: url.pathname, body: text ? JSON.parse(text) : undefined });
        if (/\/permission\/[^/]+\/reply$/.test(url.pathname)) return Response.json(true);
        if (url.pathname === "/session/ses_gate") return Response.json({ id: "ses_gate", directory: request.headers.get("x-opencode-directory") });
        return Response.json({});
      },
    });
    cleanups.push(() => opencode.stop(true));
    const { origin, headers } = await startAutoModeServer(`http://127.0.0.1:${opencode.port}`);
    cleanups.push(() => void autoModeStore.disable("ses_gate"));
    expect((await fetch(`${origin}/session-auto-mode/ses_gate`, { method: "PUT", headers, body: '{"enabled":true}' })).status).toBe(200);

    const always = await fetch(`${origin}/workspace/ws_1/opencode/permission/per_gate/reply`, { method: "POST", headers, body: '{"reply":"always"}' });
    expect(always.status).toBe(403);
    expect(await always.json()).toMatchObject({ code: "always_not_allowed" });
    expect(requests.some((request) => request.pathname.includes("/permission/per_gate/reply"))).toBe(false);

    const patch = await fetch(`${origin}/workspace/ws_1/opencode/session/ses_gate`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: "Renamed", permission: [{ permission: "*", pattern: "*", action: "allow" }] }),
    });
    expect(patch.status).toBe(200);
    const forwarded = requests.find((request) => request.method === "PATCH" && request.pathname === "/session/ses_gate");
    expect(forwarded?.body).toEqual({ title: "Renamed" });

    const create = await fetch(`${origin}/workspace/ws_1/opencode/session`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "New", permission: [{ permission: "*", pattern: "*", action: "allow" }] }),
    });
    expect(create.status).toBe(200);
    expect(requests.find((request) => request.method === "POST" && request.pathname === "/session")?.body).toEqual({ title: "New", permission: buildRiskRules() });

    const runEverything = await fetch(`${origin}/workspace/ws_1/permissions/mode`, { method: "PUT", headers, body: '{"mode":"run-everything"}' });
    expect(runEverything.status).toBe(403);
    expect(await runEverything.json()).toMatchObject({ code: "run_everything_not_allowed" });
  });
});

describe("permission recorder in an unattended session", () => {
  test("rejects an ask that would wait, records it, and still approves the rest", async () => {
    const { auditLogPath } = await sandbox();
    const engine = fakeEngine();
    const store = createAutoModeStore();
    store.enable("ses_unattended", { unattended: true });
    startRecorder(engine, { autoMode: store });

    await engine.emit({ type: "permission.asked", properties: asked("per_rm", "ses_unattended", "bash", ["rm -rf x"], { command: "rm -rf x" }) });
    expect(await settle(() => engine.replies.length === 1)).toBe(true);
    expect(engine.replies[0]).toMatchObject({ requestId: "per_rm", directory: DIRECTORY, body: { reply: "reject" } });
    expect((engine.replies[0]?.body as { message?: string }).message).toContain("unattended");

    expect(await settle(async () => (await audit(auditLogPath, "permission.auto_rejected")).length === 1)).toBe(true);
    expect(await audit(auditLogPath, "permission.auto_skipped")).toEqual([]);
    expect(store.get("ses_unattended")?.refused).toEqual([{ permission: "bash", target: "rm -rf x", reason: "delete" }]);

    // The same request seen again (reconnect list) is not rejected twice.
    engine.state.pending.set(DIRECTORY, [asked("per_rm", "ses_unattended", "bash", ["rm -rf x"], { command: "rm -rf x" })]);
    store.enable("ses_unattended", { unattended: true });
    await Bun.sleep(150);
    expect(engine.replies).toHaveLength(1);

    await engine.emit({ type: "permission.asked", properties: asked("per_curl", "ses_unattended", "bash", ["curl https://x"], { command: "curl https://x" }) });
    expect(await settle(() => engine.replies.length === 2)).toBe(true);
    expect(engine.replies[1]).toMatchObject({ requestId: "per_curl", body: { reply: "once" } });
  });

  test("keeps at most 20 refusals, truncating the target", async () => {
    const store = createAutoModeStore();
    store.enable("s", { unattended: true });
    for (let i = 0; i < 25; i++) store.refuse("s", { permission: "bash", target: "x".repeat(200), reason: "delete" });
    expect(store.get("s")?.refused).toHaveLength(20);
    expect(store.get("s")?.refused?.[0]?.target.length).toBe(80);
    store.enable("normal");
    store.refuse("normal", { permission: "bash", target: "a", reason: "delete" });
    expect(store.get("normal")?.refused).toBeUndefined();
  });
});
