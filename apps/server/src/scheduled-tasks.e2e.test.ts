import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resetGlobalAuditForTesting } from "./audit.js";
import type { EnginePoolConnection } from "./engine-pool.js";
import { startPermissionAuditRecorder } from "./permission-audit.js";
import { scheduledTasksStore } from "./scheduled-tasks.js";
import { formatLocalWall, localTimeZone } from "./scheduled-tasks-schedule.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const TOKEN = "owt_test_token";
const SANDBOX_ENV = [
  "HARNESS_RUNTIME_DB", "HARNESS_AUDIT_LOG", "HARNESS_TOKEN_STORE", "HARNESS_DATA_DIR", "HARNESS_ENV_STORE",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME",
  "HARNESS_SCHEDULER_TICK_MS", "HARNESS_SCHEDULER_RUN_LIMIT_MS", "HARNESS_GATEWAY_BASE_URL",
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
});

async function settle(check: () => boolean | Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await Bun.sleep(20);
  }
  return check();
}

/** Throwaway data dirs for one test; nothing touches the real profile. */
async function sandbox(extra: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), "harness-scheduled-"));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => undefined));
  await mkdir(join(root, "workspace", ".opencode"), { recursive: true });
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
    HARNESS_SCHEDULER_TICK_MS: "50",
    ...extra,
  });
  delete process.env.HARNESS_GATEWAY_BASE_URL;
  resetGlobalAuditForTesting();
  return { root, workspace: join(root, "workspace") };
}

type Body = Record<string, unknown>;
type EngineSession = { id: string; title: string; messages: Array<{ info: Body; parts: Body[] }>; busy: boolean };

function textMessage(sessionID: string, id: string, role: string, text: string, info: Body = {}) {
  return { info: { id, sessionID, role, time: { created: 100 }, ...info }, parts: [{ id: `prt_${id}`, messageID: id, sessionID, type: "text", text }] };
}

/** A stand-in engine: sessions, prompts, the permission event stream and its reply route. */
function fakeEngine(directory: string) {
  const sessions = new Map<string, EngineSession>();
  const sourceId = "ses_source";
  sessions.set(sourceId, {
    id: sourceId,
    title: "Source chat",
    busy: false,
    messages: [textMessage(sourceId, "msg_src", "user", "hello", { model: { providerID: "anthropic", modelID: "claude-test" }, variant: "high" })],
  });
  const created: Array<{ id: string; title: unknown }> = [];
  const prompts: Array<{ sessionId: string; body: Body }> = [];
  const replies: Array<{ requestId: string; body: Body }> = [];
  let aborts = 0;
  let counter = 0;
  let push: ((frame: unknown) => void) | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      const sessionJson = (s: EngineSession) => ({ id: s.id, title: s.title, slug: s.id, directory, time: { created: 100, updated: 100 } });
      if (path === "/global/event") {
        const encoder = new TextEncoder();
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            push = (frame) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ payload: { type: "server.connected", properties: {} } })}\n\n`));
          },
          cancel() { push = null; },
        }), { headers: { "content-type": "text/event-stream" } });
      }
      if (path === "/permission" && request.method === "GET") return Response.json([]);
      const reply = path.match(/^\/permission\/([^/]+)\/reply$/);
      if (reply && request.method === "POST") {
        replies.push({ requestId: decodeURIComponent(reply[1] ?? ""), body: (await request.json()) as Body });
        return Response.json(true);
      }
      if (path === "/session" && request.method === "POST") {
        const body = (await request.json()) as Body;
        const id = `ses_run_${++counter}`;
        const session: EngineSession = { id, title: String(body.title ?? ""), messages: [], busy: false };
        sessions.set(id, session);
        created.push({ id, title: body.title });
        return Response.json(sessionJson(session));
      }
      if (path === "/session/status") {
        return Response.json(Object.fromEntries([...sessions.values()].filter((s) => s.busy).map((s) => [s.id, { type: "busy" }])));
      }
      const match = path.match(/^\/session\/([^/]+)(?:\/(message|todo|prompt_async|abort))?$/);
      const session = match ? sessions.get(match[1] ?? "") : undefined;
      if (match && session) {
        const [, , action] = match;
        if (!action) return Response.json(sessionJson(session));
        if (action === "message") return Response.json(session.messages);
        if (action === "todo") return Response.json([]);
        if (action === "abort") { aborts += 1; session.busy = false; return Response.json(true); }
        if (action === "prompt_async") {
          const body = (await request.json()) as Body;
          prompts.push({ sessionId: session.id, body });
          session.messages.push(textMessage(session.id, `msg_u${session.messages.length}`, "user", "prompt"));
          session.busy = true;
          return new Response(null, { status: 204 });
        }
      }
      return Response.json({ code: "not_found", message: `Not found: ${request.method} ${path}` }, { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  const connection: EnginePoolConnection = {
    generationId: "gen_1", role: "primary", baseUrl: `http://127.0.0.1:${server.port}`, username: "probe", password: "probe",
  };
  return {
    url: connection.baseUrl,
    connection,
    created,
    prompts,
    replies,
    aborts: () => aborts,
    /** The model finishes its turn with a final answer, once the prompt has reached it. */
    async release(sessionId: string, text: string) {
      if (!(await settle(() => prompts.some((p) => p.sessionId === sessionId)))) throw new Error(`no prompt reached ${sessionId}`);
      const session = sessions.get(sessionId)!;
      session.messages.push(textMessage(sessionId, `msg_a${session.messages.length}`, "assistant", text));
      session.busy = false;
    },
    async emitAsk(sessionID: string, id: string, command: string) {
      if (!(await settle(() => push !== null))) throw new Error("no event stream attached");
      push!({ directory, payload: { type: "permission.asked", properties: { id, sessionID, permission: "bash", patterns: [command], metadata: { command }, always: [] } } });
    },
  };
}

async function boot(options: { env?: Record<string, string>; seed?: (config: ServerConfig) => Promise<void> } = {}) {
  const { workspace } = await sandbox(options.env);
  const engine = fakeEngine(workspace);
  const recorder = startPermissionAuditRecorder({
    config: { workspaces: [] } as unknown as ServerConfig,
    primary: () => engine.connection,
    workspaceIdForDirectory: async (directory) => (directory === workspace ? "ws_1" : null),
    directories: () => [workspace],
    reconnectMs: 50,
    autoModeRetryMs: 50,
  });
  cleanups.push(recorder.stop);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: TOKEN,
    hostToken: "owt_host_token",
    configPath: join(workspace, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [{ id: "ws_1", name: "Workspace", path: workspace, preset: "starter", workspaceType: "local", baseUrl: engine.url }],
    authorizedRoots: [workspace],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
    scheduledTasks: true,
  };
  await options.seed?.(config);
  const server = await startServer(config);
  cleanups.push(() => server.stop());
  const base = `http://127.0.0.1:${server.port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, json: (text ? JSON.parse(text) : null) as any };
  };
  const view = async () => (await call("GET", "/scheduled-tasks")).json;
  const save = (proposalId: string, proposal: Body, extra: Body = {}) =>
    call("POST", `/scheduled-tasks/proposals/${proposalId}`, { decision: "save", proposal, workspaceId: "ws_1", ...extra });
  return { engine, config, call, view, save, workspace };
}

const DAILY = { kind: "daily", time: "08:00" } as const;
const onceIn = (ms: number) => ({ kind: "once", at: formatLocalWall(Date.now() + ms, localTimeZone()) });

function seededTask(id: string, name: string, schedule: Body, nextRunAt: number | null, extra: Body = {}) {
  return {
    id, name, prompt: `Run ${name}`, schedule, workspaceId: "ws_1", sourceSessionId: null, model: null,
    paused: false, done: false, nextRunAt, createdAt: 1, updatedAt: 1, ...extra,
  };
}
const seedState = (config: ServerConfig, tasks: unknown[], runs: unknown[] = []) =>
  scheduledTasksStore.set(config, "desktop", { version: 1, tasks, runs, decisions: [] } as never);
const HOUR = 3_600_000;

// Boot and polling are slow when the machine is busy; every wait below has its own deadline.
setDefaultTimeout(60_000);

describe("scheduled tasks: saved proposal to finished run", () => {
  test("a due task starts an unattended session, refuses what would ask, and records the run", async () => {
    const t = await boot();
    const saved = await t.save("stp_run1", { action: "create", name: "Morning summary", prompt: "Summarise my day", schedule: onceIn(1500) }, { sourceSessionId: "ses_source" });
    expect(saved.status).toBe(200);
    expect(saved.json).toMatchObject({ state: "saved" });
    const taskId = saved.json.taskId as string;

    const listed = await t.view();
    expect(Object.keys(listed).sort()).toEqual(["decisions", "limits", "runs", "tasks", "timeZone"]);
    expect(listed.limits).toEqual({ maxActive: 20, minIntervalMinutes: 15 });
    expect(listed.tasks[0]).toMatchObject({ id: taskId, name: "Morning summary", state: "idle", model: { providerId: "anthropic", modelId: "claude-test", variant: "high" } });
    expect(listed.tasks[0].summary).toStartWith("Once on");
    expect(listed.tasks[0].nextRuns).toHaveLength(1);

    // Becomes due: a session starts with the prompt, the scheduled agent and the captured model.
    expect(await settle(() => t.engine.prompts.length === 1)).toBe(true);
    const [created] = t.engine.created;
    expect(created?.title).toBe("Scheduled: Morning summary");
    const prompt = t.engine.prompts[0]!;
    expect(prompt.sessionId).toBe(created!.id);
    expect(prompt.body).toMatchObject({
      parts: [{ type: "text", text: "Summarise my day" }],
      agent: "harness-scheduled",
      model: { providerID: "anthropic", modelID: "claude-test" },
      variant: "high",
    });
    expect(String(prompt.body.system)).toContain("unattended");
    expect((await t.view()).tasks[0].state).toBe("running");

    // An ask that would wait is rejected, never left pending.
    await t.engine.emitAsk(created!.id, "per_rm", "rm -rf build");
    expect(await settle(() => t.engine.replies.length === 1)).toBe(true);
    expect(t.engine.replies[0]).toMatchObject({ requestId: "per_rm", body: { reply: "reject" } });

    await t.engine.release(created!.id, "Summarised. I could not delete the build folder.");
    expect(await settle(async () => (await t.view()).runs[0]?.status === "succeeded")).toBe(true);
    const done = await t.view();
    expect(done.runs[0]).toMatchObject({
      taskId, taskName: "Morning summary", sessionId: created!.id, trigger: "schedule", status: "succeeded",
      summary: "Summarised. I could not delete the build folder.",
    });
    expect(done.runs[0].refused[0]).toMatchObject({ permission: "bash", target: "rm -rf build", reason: "delete" });
    expect(done.tasks[0]).toMatchObject({ done: true, state: "idle" });
    expect(done.tasks[0].lastRun.id).toBe(done.runs[0].id);
  });

  test("runs one task at a time, the next only after the first settles", async () => {
    const t = await boot({
      seed: (config) => seedState(config, [
        seededTask("sch_a", "First", DAILY, Date.now() - 2000),
        seededTask("sch_b", "Second", DAILY, Date.now() - 1000),
      ]),
    });
    expect(await settle(() => t.engine.created.length === 1)).toBe(true);
    // Observable state, not a sleep: the second task is waiting while the first runs.
    expect(await settle(async () => (await t.view()).tasks.map((task: any) => task.state).sort().join() === "queued,running")).toBe(true);
    expect(t.engine.created).toHaveLength(1);

    await t.engine.release(t.engine.created[0]!.id, "First done");
    expect(await settle(() => t.engine.created.length === 2)).toBe(true);
    expect(t.engine.created.map((c) => c.title)).toEqual(["Scheduled: First", "Scheduled: Second"]);
    await t.engine.release(t.engine.created[1]!.id, "Second done");
    expect(await settle(async () => (await t.view()).runs.filter((r: any) => r.status === "succeeded").length === 2)).toBe(true);
  });

  test("a run that never settles is aborted and recorded as timed out", async () => {
    const t = await boot({ env: { HARNESS_SCHEDULER_RUN_LIMIT_MS: "300" } });
    await t.save("stp_slow", { action: "create", name: "Slow", prompt: "Never ends", schedule: onceIn(1200) });
    expect(await settle(async () => (await t.view()).runs[0]?.status === "timed_out")).toBe(true);
    expect(t.engine.aborts()).toBe(1);
  });
});

describe("scheduled tasks: launch catch-up", () => {
  test("runs a recent miss once, records older misses as skipped, and closes a leftover run", async () => {
    const now = Date.now();
    const every24h = { kind: "interval", everyMinutes: 1440 };
    const t = await boot({
      seed: (config) => seedState(config, [
        // One miss, 2 h ago: runs once.
        seededTask("sch_recent", "Recent", { ...every24h, anchorAt: now - 26 * HOUR }, now - 2 * HOUR),
        // Misses 40 h and 16 h ago are both older than the 12 h window: skipped, no run.
        seededTask("sch_old", "Old", { ...every24h, anchorAt: now - 64 * HOUR }, now - 40 * HOUR),
      ], [{
        id: "run_left", taskId: "sch_recent", taskName: "Recent", workspaceId: "ws_1", sessionId: "ses_gone", trigger: "schedule",
        scheduledFor: now - 3 * HOUR, startedAt: now - 3 * HOUR, finishedAt: null, status: "running", error: null, summary: null, refused: [],
      }]),
    });
    expect(await settle(() => t.engine.created.length === 1)).toBe(true);
    // The launch pass is finished once the leftover run is closed and the old misses are recorded.
    expect(await settle(async () => {
      const v = await t.view();
      return v.runs.some((r: any) => r.id === "run_left" && r.status === "interrupted") && v.runs.some((r: any) => r.taskId === "sch_old" && r.status === "skipped");
    })).toBe(true);
    expect(t.engine.created.map((c) => c.title)).toEqual(["Scheduled: Recent"]);

    const listed = await t.view();
    const old = listed.tasks.find((task: any) => task.id === "sch_old");
    expect(old.nextRunAt).toBeGreaterThan(now);
    expect(old.state).toBe("idle");
    const skipped = listed.runs.find((run: any) => run.taskId === "sch_old");
    expect(skipped).toMatchObject({ status: "skipped", skippedCount: 2, sessionId: null });
    expect(skipped.error).toContain("app was closed");
    expect(listed.runs.find((run: any) => run.id === "run_left")).toMatchObject({ status: "interrupted", error: "The app closed during this run" });
    expect(listed.tasks.find((task: any) => task.id === "sch_recent").nextRunAt).toBeGreaterThan(now);
    await t.engine.release(t.engine.created[0]!.id, "ok");
  });
});

describe("scheduled tasks: limits and routes", () => {
  test("enforces 20 active tasks, a 15 minute interval, and a future once", async () => {
    const t = await boot();
    for (let i = 0; i < 20; i++) {
      const r = await t.save(`stp_l${i}`, { action: "create", name: `T${i}`, prompt: "x", schedule: { kind: "interval", everyMinutes: 60 } });
      expect(r.status).toBe(200);
    }
    const over = await t.save("stp_l20", { action: "create", name: "T20", prompt: "x", schedule: { kind: "interval", everyMinutes: 60 } });
    expect(over.status).toBe(409);
    expect(over.json.code).toBe("too_many_tasks");

    const first = (await t.view()).tasks[0];
    expect((await t.call("PATCH", `/scheduled-tasks/${first.id}`, { paused: true })).status).toBe(200);
    expect((await t.save("stp_l21", { action: "create", name: "T21", prompt: "x", schedule: { kind: "interval", everyMinutes: 60 } })).status).toBe(200);
    const resume = await t.call("PATCH", `/scheduled-tasks/${first.id}`, { paused: false });
    expect(resume.status).toBe(409);
    expect(resume.json.code).toBe("too_many_tasks");

    const tooOften = await t.save("stp_fast", { action: "create", name: "Fast", prompt: "x", schedule: { kind: "interval", everyMinutes: 10 } });
    expect(tooOften.status).toBe(400);
    expect(tooOften.json.code).toBe("invalid_schedule");
    const past = await t.save("stp_past", { action: "create", name: "Past", prompt: "x", schedule: { kind: "once", at: "2020-01-01T09:00" } });
    expect(past.status).toBe(400);
    expect(past.json.code).toBe("invalid_schedule");
    const bad = await t.save("stp_bad", { action: "create", name: "Bad" });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe("invalid_payload");
    expect((await t.save("stp_nows", { action: "create", name: "N", prompt: "x", schedule: DAILY }, { workspaceId: "ws_missing" })).status).toBe(404);
  });

  test("records decisions, edits, pauses, runs now, and deletes", async () => {
    const t = await boot();
    const proposal = { action: "create", name: "Daily", prompt: "Do it", schedule: DAILY };
    const first = await t.save("stp_d1", proposal);
    const again = await t.save("stp_d1", proposal);
    expect(again.json).toEqual(first.json);
    expect((await t.view()).tasks).toHaveLength(1);
    const taskId = first.json.taskId as string;

    const cancelled = await t.call("POST", "/scheduled-tasks/proposals/stp_d2", { decision: "cancel", proposal, workspaceId: "ws_1" });
    expect(cancelled.json).toMatchObject({ state: "cancelled" });
    expect((await t.view()).decisions).toMatchObject({ stp_d1: { state: "saved", taskId }, stp_d2: { state: "cancelled" } });
    expect((await t.view()).tasks).toHaveLength(1);

    const edited = await t.save("stp_d3", { action: "update", taskId, name: "Renamed", schedule: { kind: "weekly", days: ["mon"], time: "09:30" } });
    expect(edited.status).toBe(200);
    expect((await t.view()).tasks[0]).toMatchObject({ name: "Renamed", summary: "Every Monday at 9:30 AM" });
    expect((await t.save("stp_d4", { action: "pause", taskId: "sch_nope" })).status).toBe(404);

    const paused = await t.call("PATCH", `/scheduled-tasks/${taskId}`, { paused: true });
    expect(paused.json).toMatchObject({ paused: true, nextRuns: [] });
    const resumed = await t.call("PATCH", `/scheduled-tasks/${taskId}`, { paused: false });
    expect(resumed.json.paused).toBe(false);
    expect(resumed.json.nextRuns).toHaveLength(3);

    const run = await t.call("POST", `/scheduled-tasks/${taskId}/run`);
    expect(run.status).toBe(202);
    expect(await settle(() => t.engine.created.length === 1)).toBe(true);
    expect((await t.call("POST", `/scheduled-tasks/${taskId}/run`)).json.code).toBe("already_queued");
    const refused = await t.call("DELETE", `/scheduled-tasks/${taskId}`);
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe("task_running");
    expect((await t.save("stp_d5", { action: "delete", taskId })).status).toBe(409);

    await t.engine.release(t.engine.created[0]!.id, "done");
    expect(await settle(async () => (await t.view()).runs[0]?.status === "succeeded")).toBe(true);
    expect((await t.view()).runs[0]).toMatchObject({ trigger: "manual", scheduledFor: null });

    expect((await t.call("DELETE", `/scheduled-tasks/${taskId}`)).status).toBe(204);
    const after = await t.view();
    expect(after.tasks).toEqual([]);
    expect(after.runs).toEqual([]);
    expect((await t.call("DELETE", `/scheduled-tasks/${taskId}`)).json.code).toBe("task_not_found");
    expect((await t.call("POST", `/scheduled-tasks/${taskId}/run`)).status).toBe(404);
  });
});
