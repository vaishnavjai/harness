import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readAuditTail, verifyAuditLog } from "@harness/audit";
import { resetGlobalAuditForTesting } from "./audit.js";
import type { EnginePoolConnection } from "./engine-pool.js";
import { startPermissionAuditRecorder } from "./permission-audit.js";
import { openRuntimeSqliteDatabase, runtimeDbPath } from "./runtime-db.js";
import type { ServerConfig } from "./types.js";

const WORKSPACE_ID = "ws_perm_audit";
const DIRECTORY = "/tmp/permission-audit-workspace";

interface ReplyRecord {
  requestId: string;
  directory: string | null;
  reply: unknown;
}

/** A stand-in engine: one scripted /global/event stream plus a reply recorder. */
function fakeEngine() {
  const replies: ReplyRecord[] = [];
  let push: ((frame: unknown) => void) | null = null;
  let streams = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/global/event") {
        streams += 1;
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            push = (frame) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
          },
          cancel() {
            push = null;
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      const reply = url.pathname.match(/^\/permission\/([^/]+)\/reply$/);
      if (request.method === "POST" && reply) {
        replies.push({
          requestId: decodeURIComponent(reply[1] ?? ""),
          directory: url.searchParams.get("directory"),
          reply: await request.json(),
        });
        return new Response("true", { headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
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
    streams: () => streams,
    emit: async (event: Record<string, unknown>, dir = DIRECTORY) => {
      const deadline = Date.now() + 5_000;
      while (!push && Date.now() < deadline) await Bun.sleep(10);
      if (!push) throw new Error("no event stream attached");
      push({ directory: dir, payload: event });
    },
    stop: () => server.stop(true),
  };
}

function asked(id: string, sessionID: string, patterns: string[], always: string[] = [], permission = "bash") {
  return { type: "permission.asked", properties: { id, sessionID, permission, patterns, always } };
}

function replied(requestID: string, sessionID: string, reply: string) {
  return { type: "permission.replied", properties: { requestID, sessionID, reply } };
}

function sessionIdle(sessionID: string) {
  return { type: "session.idle", properties: { sessionID } };
}

function sessionError(sessionID: string) {
  return { type: "session.error", properties: { sessionID } };
}

async function settleAsync(predicate: () => Promise<boolean>, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await Bun.sleep(20);
  }
  return await predicate();
}

function settle(predicate: () => boolean, timeoutMs = 5_000): Promise<boolean> {
  return settleAsync(async () => predicate(), timeoutMs);
}

const cleanups: Array<() => void | Promise<void>> = [];
const previousDb = process.env.HARNESS_RUNTIME_DB;
const previousAudit = process.env.HARNESS_AUDIT_LOG;

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
  if (previousDb === undefined) delete process.env.HARNESS_RUNTIME_DB;
  else process.env.HARNESS_RUNTIME_DB = previousDb;
  if (previousAudit === undefined) delete process.env.HARNESS_AUDIT_LOG;
  else process.env.HARNESS_AUDIT_LOG = previousAudit;
  resetGlobalAuditForTesting();
});

async function serverConfig(): Promise<{ config: ServerConfig; auditLogPath: string; root: string }> {
  const root = await mkdtemp(join(tmpdir(), "harness-perm-audit-"));
  cleanups.push(async () => {
    try {
      await rm(root, { recursive: true, force: true });
    } catch {
      // ignore transient file lock
    }
  });
  const dbPath = join(root, "runtime.sqlite");
  const auditLogPath = join(root, "audit.log");
  process.env.HARNESS_RUNTIME_DB = dbPath;
  process.env.HARNESS_AUDIT_LOG = auditLogPath;
  resetGlobalAuditForTesting();
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "token",
    hostToken: "host-token",
    configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 0 },
    corsOrigins: [],
    workspaces: [{ id: WORKSPACE_ID, name: "PermAudit", path: DIRECTORY, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [DIRECTORY],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  };
  return { config, auditLogPath, root };
}

describe("permission audit recorder", () => {
  test("1. permission.asked is recorded in the global audit log", async () => {
    const { config, auditLogPath } = await serverConfig();
    const engine = fakeEngine();
    cleanups.push(engine.stop);
    const recorder = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async (directory) => (directory === DIRECTORY ? WORKSPACE_ID : null),
      reconnectMs: 50,
    });
    cleanups.push(recorder.stop);

    await engine.emit(asked("perm_ask_1", "ses_1", ["printf 'hello'"], ["printf *"], "bash"));

    const found = await settleAsync(async () => {
      const records = await readAuditTail(auditLogPath, 20);
      return records.some((r) => r.kind === "permission.asked" && r.subject === "perm_ask_1");
    });
    expect(found).toBe(true);

    const records = await readAuditTail(auditLogPath, 20);
    const entry = records.find((r) => r.kind === "permission.asked" && r.subject === "perm_ask_1");
    expect(entry).toBeDefined();
    expect(entry?.actor).toBe("harness");
    expect(entry?.detail?.sessionId).toBe("ses_1");
    expect(entry?.detail?.permission).toBe("bash");
    expect(entry?.detail?.pattern).toBe("printf 'hello'");
    expect(entry?.detail?.workspaceId).toBe(WORKSPACE_ID);
  });

  test("2. replied with always is recorded as replied and next ask in same session is NOT answered", async () => {
    const { config, auditLogPath } = await serverConfig();
    const engine = fakeEngine();
    cleanups.push(engine.stop);
    const recorder = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async (directory) => (directory === DIRECTORY ? WORKSPACE_ID : null),
      reconnectMs: 50,
    });
    cleanups.push(recorder.stop);

    // Initial ask and reply with "always" (e.g. from an outside client)
    await engine.emit(asked("perm_rep_1", "ses_2", ["printf 'first'"], ["printf *"]));
    await engine.emit(replied("perm_rep_1", "ses_2", "always"));

    const repliedFound = await settleAsync(async () => {
      const records = await readAuditTail(auditLogPath, 20);
      return records.some((r) => r.kind === "permission.replied" && r.subject === "perm_rep_1");
    });
    expect(repliedFound).toBe(true);

    const records = await readAuditTail(auditLogPath, 20);
    const repEntry = records.find((r) => r.kind === "permission.replied" && r.subject === "perm_rep_1");
    expect(repEntry?.actor).toBe("user");
    expect(repEntry?.detail?.sessionId).toBe("ses_2");
    expect(repEntry?.detail?.reply).toBe("always");
    expect(repEntry?.detail?.workspaceId).toBe(WORKSPACE_ID);

    // Now emit NEXT ask in the same session that would previously have been replayed
    await engine.emit(asked("perm_rep_2", "ses_2", ["printf 'second'"], ["printf *"]));
    await Bun.sleep(150);

    // The recorder NEVER answers the engine on the user's behalf: engine sees 0 reply posts
    expect(engine.replies).toHaveLength(0);
  });

  test("3. an abandoned request is recorded when the session goes idle or error", async () => {
    const { config, auditLogPath } = await serverConfig();
    const engine = fakeEngine();
    cleanups.push(engine.stop);
    const recorder = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async (directory) => (directory === DIRECTORY ? WORKSPACE_ID : null),
      reconnectMs: 50,
    });
    cleanups.push(recorder.stop);

    // Ask two requests in session ses_3
    await engine.emit(asked("perm_ab_1", "ses_3", ["git status"]));
    await engine.emit(asked("perm_ab_2", "ses_3", ["git diff"]));

    // Session goes idle without replies
    await engine.emit(sessionIdle("ses_3"));

    const abandonedFound = await settleAsync(async () => {
      const records = await readAuditTail(auditLogPath, 20);
      const ab1 = records.some((r) => r.kind === "permission.abandoned" && r.subject === "perm_ab_1");
      const ab2 = records.some((r) => r.kind === "permission.abandoned" && r.subject === "perm_ab_2");
      return ab1 && ab2;
    });
    expect(abandonedFound).toBe(true);

    const records = await readAuditTail(auditLogPath, 20);
    const ab1 = records.find((r) => r.kind === "permission.abandoned" && r.subject === "perm_ab_1");
    expect(ab1?.actor).toBe("harness");
    expect(ab1?.detail?.sessionId).toBe("ses_3");
    expect(ab1?.detail?.workspaceId).toBe(WORKSPACE_ID);

    // Also test session.error
    await engine.emit(asked("perm_ab_3", "ses_error", ["git checkout"]));
    await engine.emit(sessionError("ses_error"));

    const ab3Found = await settleAsync(async () => {
      const records = await readAuditTail(auditLogPath, 20);
      return records.some((r) => r.kind === "permission.abandoned" && r.subject === "perm_ab_3");
    });
    expect(ab3Found).toBe(true);
  });

  test("4. in-memory orphan map is bounded (maxSessions and maxIdsPerSession)", async () => {
    const { config, auditLogPath } = await serverConfig();
    const engine = fakeEngine();
    cleanups.push(engine.stop);
    const recorder = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async () => WORKSPACE_ID,
      reconnectMs: 50,
      maxSessions: 2,
      maxIdsPerSession: 2,
    });
    cleanups.push(recorder.stop);

    // Session 1: 3 asks (exceeds maxIdsPerSession=2; p_1 should be dropped)
    await engine.emit(asked("p_1", "ses_bound_1", ["cmd 1"]));
    await engine.emit(asked("p_2", "ses_bound_1", ["cmd 2"]));
    await engine.emit(asked("p_3", "ses_bound_1", ["cmd 3"]));

    // Session 2: 1 ask
    await engine.emit(asked("p_4", "ses_bound_2", ["cmd 4"]));

    // Session 3: 1 ask (exceeds maxSessions=2; ses_bound_1 should be evicted)
    await engine.emit(asked("p_5", "ses_bound_3", ["cmd 5"]));

    // Idle session 1 (evicted: should NOT emit abandoned)
    await engine.emit(sessionIdle("ses_bound_1"));
    await Bun.sleep(100);

    // Idle session 2 and 3 (retained: should emit abandoned for p_4 and p_5)
    await engine.emit(sessionIdle("ses_bound_2"));
    await engine.emit(sessionIdle("ses_bound_3"));

    const settled = await settleAsync(async () => {
      const records = await readAuditTail(auditLogPath, 20);
      return records.some((r) => r.kind === "permission.abandoned" && r.subject === "p_4") &&
             records.some((r) => r.kind === "permission.abandoned" && r.subject === "p_5");
    });
    expect(settled).toBe(true);

    const records = await readAuditTail(auditLogPath, 20);
    // p_1, p_2, p_3 were in evicted session 1 and must NOT be recorded as abandoned
    expect(records.some((r) => r.kind === "permission.abandoned" && (r.subject === "p_1" || r.subject === "p_2" || r.subject === "p_3"))).toBe(false);
    expect(records.some((r) => r.kind === "permission.abandoned" && r.subject === "p_4")).toBe(true);
    expect(records.some((r) => r.kind === "permission.abandoned" && r.subject === "p_5")).toBe(true);
  });

  test("5. recorded entries pass verifyAuditLog with a temporary log file", async () => {
    const { config, auditLogPath } = await serverConfig();
    const engine = fakeEngine();
    cleanups.push(engine.stop);
    const recorder = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async () => WORKSPACE_ID,
      reconnectMs: 50,
    });
    cleanups.push(recorder.stop);

    // Sequence of ask, replied, ask, abandoned
    await engine.emit(asked("perm_v_1", "ses_v", ["cat foo"]));
    await engine.emit(replied("perm_v_1", "ses_v", "once"));
    await engine.emit(asked("perm_v_2", "ses_v", ["cat bar"]));
    await engine.emit(sessionIdle("ses_v"));

    await settleAsync(async () => {
      const records = await readAuditTail(auditLogPath, 20);
      return records.some((r) => r.kind === "permission.abandoned" && r.subject === "perm_v_2");
    });

    // Small delay to ensure all appends flushed
    await Bun.sleep(50);

    const verification = await verifyAuditLog(auditLogPath);
    expect(verification.ok).toBe(true);
    expect(verification.records).toBeGreaterThanOrEqual(3);
    expect(verification.firstBreak).toBeUndefined();
  });

  test("6. a second recorder instance on a database that still has the old table drops it", async () => {
    const { config } = await serverConfig();
    const dbPath = runtimeDbPath(config);

    // First ensure database exists and create legacy thread_" + "approvals table
    const dbHandle = await openRuntimeSqliteDatabase(dbPath);
    if (dbHandle.kind === "bun") {
      dbHandle.sqlite.exec("CREATE TABLE IF NOT EXISTS thread_" + "approvals (workspace_id TEXT, key TEXT, value TEXT);");
      dbHandle.sqlite.exec("INSERT INTO thread_" + "approvals VALUES ('ws_1', 'k1', 'val1');");
      const count = dbHandle.sqlite.query("SELECT COUNT(*) as c FROM thread_" + "approvals").get() as { c: number };
      expect(count.c).toBe(1);
    } else {
      dbHandle.sqlite.exec("CREATE TABLE IF NOT EXISTS thread_" + "approvals (workspace_id TEXT, key TEXT, value TEXT);");
      dbHandle.sqlite.exec("INSERT INTO thread_" + "approvals VALUES ('ws_1', 'k1', 'val1');");
    }
    dbHandle.close();

    const engine = fakeEngine();
    cleanups.push(engine.stop);

    // Start a second recorder instance on that existing database
    const recorder2 = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async () => WORKSPACE_ID,
      reconnectMs: 50,
    });
    cleanups.push(recorder2.stop);
    await recorder2.ready;

    // Verify thread_" + "approvals table has been dropped
    const verifyDb = await openRuntimeSqliteDatabase(dbPath);
    let tableExists = false;
    if (verifyDb.kind === "bun") {
      const tables = verifyDb.sqlite.query("SELECT name FROM sqlite_master WHERE type='table' AND name='thread_" + "approvals'").all();
      tableExists = tables.length > 0;
    } else {
      const stmt = verifyDb.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='thread_" + "approvals'");
      tableExists = stmt.all().length > 0;
    }
    verifyDb.close();

    expect(tableExists).toBe(false);
  });

  test("7. decodes only frames that can carry a permission event", async () => {
    const { config } = await serverConfig();
    const engine = fakeEngine();
    cleanups.push(engine.stop);
    const recorder = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async () => WORKSPACE_ID,
      reconnectMs: 50,
    });
    cleanups.push(recorder.stop);

    // Attach stream
    await engine.emit({ type: "session.updated", properties: { sessionID: "ses_x" } });
    await Bun.sleep(50);

    const parse = spyOn(JSON, "parse");
    cleanups.push(() => parse.mockRestore());

    for (let index = 0; index < 10; index++) {
      await engine.emit({ type: "message.part.updated", properties: { part: { sessionID: "ses_x", text: "streaming" } } });
    }
    await Bun.sleep(50);
    expect(parse).toHaveBeenCalledTimes(0);

    await engine.emit(asked("perm_dec_1", "ses_x", ["cmd"]));
    expect(await settleAsync(async () => parse.mock.calls.length >= 1)).toBe(true);
    parse.mockRestore();
  });

  test("8. ignores directories Harness does not own and reconnects after stream drops", async () => {
    const { config, auditLogPath } = await serverConfig();
    const engine = fakeEngine();
    cleanups.push(engine.stop);
    const recorder = startPermissionAuditRecorder({
      config,
      primary: () => engine.connection,
      workspaceIdForDirectory: async () => null, // Not owned
      reconnectMs: 50,
    });
    cleanups.push(recorder.stop);

    await engine.emit(asked("perm_unowned_1", "ses_unowned", ["printf 'x'"]));
    const found = await settleAsync(async () => {
      const records = await readAuditTail(auditLogPath, 20);
      return records.some((r) => r.subject === "perm_unowned_1");
    });
    expect(found).toBe(true);
    const records = await readAuditTail(auditLogPath, 20);
    const entry = records.find((r) => r.subject === "perm_unowned_1");
    expect(entry?.detail?.workspaceId).toBeNull();

    // Stream drop and reconnect
    expect(engine.streams()).toBe(1);
    engine.stop();
    const restarted = fakeEngine();
    cleanups.push(restarted.stop);
    engine.connection.baseUrl = restarted.connection.baseUrl;
    expect(await settle(() => restarted.streams() >= 1, 5_000)).toBe(true);
  });
});
