/**
 * Scheduled tasks: saved prompts the desktop server runs, one at a time, while
 * the app is open. State is one JSON row in the runtime DB; this process is its
 * only writer. A run is an ordinary session started through the server's own
 * handler, in auto mode with asks refused (see auto-mode.ts "unattended").
 */
import { randomUUID } from "node:crypto";
import { createHeadlessThreadClient, toTranscript, type HeadlessThreadModel } from "@harness/headless-threads";
import { z } from "zod";

import { autoModeStore, type AutoModeRefusal } from "./auto-mode.js";
import { ApiError } from "./errors.js";
import { gatewaySession } from "./gateway-session.js";
import {
  MAX_ACTIVE_TASKS,
  MIN_INTERVAL_MINUTES,
  anchorSchedule,
  describeSchedule,
  localTimeZone,
  nextOccurrence,
  nextOccurrences,
  planDue,
  proposalSchema,
  scheduleError,
  scheduleSchema,
  type Proposal,
  type StoredSchedule,
} from "./scheduled-tasks-schedule.js";
import type { ServerConfig } from "./types.js";
import { createWorkspaceKvStore, isRecord } from "./workspace-kv-store.js";

const STATE_KEY = "desktop";
const MAX_RUNS = 100;
const MAX_DECISIONS = 200;
const DEFAULT_TICK_MS = 30_000;
const DEFAULT_RUN_LIMIT_MS = 30 * 60_000;
const POLL_MS = 2_000;

const modelSchema = z.object({ providerId: z.string(), modelId: z.string(), variant: z.string().optional() });
const taskSchema = z.object({
  id: z.string(), name: z.string(), prompt: z.string(),
  schedule: z.custom<StoredSchedule>((v) => scheduleSchema.safeParse(v).success),
  workspaceId: z.string(), sourceSessionId: z.string().nullable(), model: modelSchema.nullable(),
  paused: z.boolean(), done: z.boolean(), nextRunAt: z.number().nullable(), createdAt: z.number(), updatedAt: z.number(),
});
const runSchema = z.object({
  id: z.string(), taskId: z.string(), taskName: z.string(), workspaceId: z.string(), sessionId: z.string().nullable(),
  trigger: z.enum(["schedule", "manual"]), scheduledFor: z.number().nullable(),
  startedAt: z.number().nullable(), finishedAt: z.number().nullable(),
  status: z.enum(["running", "succeeded", "failed", "timed_out", "interrupted", "skipped"]),
  error: z.string().nullable(), summary: z.string().nullable(),
  refused: z.array(z.object({ permission: z.string(), target: z.string(), reason: z.string() })),
  skippedCount: z.number().optional(),
});
const decisionSchema = z.object({
  proposalId: z.string(), state: z.enum(["saved", "cancelled"]), taskId: z.string().nullable(), at: z.number(),
});
const stateSchema = z.object({
  version: z.literal(1), tasks: z.array(taskSchema), runs: z.array(runSchema).max(MAX_RUNS), decisions: z.array(decisionSchema).max(MAX_DECISIONS),
});
export type ScheduledTask = z.infer<typeof taskSchema>;
export type ScheduledRun = z.infer<typeof runSchema>;
type State = z.infer<typeof stateSchema>;

export const scheduledTasksStore = createWorkspaceKvStore<State>({
  tableName: "scheduled_tasks", valueColumn: "state_json",
  parse: (json) => stateSchema.parse(JSON.parse(json)),
  serialize: JSON.stringify,
});

const shortId = () => randomUUID().replaceAll("-", "").slice(0, 12);
const isActive = (task: ScheduledTask) => !task.paused && !task.done;

export type StartScheduledTasksOptions = {
  config: ServerConfig;
  /** The server's own request handler, so runs use the same proxy and rules as the app. */
  fetch: (request: Request) => Promise<Response>;
  ready: () => boolean;
  tickMs?: number;
  runLimitMs?: number;
};

export async function startScheduledTasks(options: StartScheduledTasksOptions) {
  const { config } = options;
  const tickMs = options.tickMs ?? (Number(process.env.HARNESS_SCHEDULER_TICK_MS) || DEFAULT_TICK_MS);
  const runLimitMs = options.runLimitMs ?? (Number(process.env.HARNESS_SCHEDULER_RUN_LIMIT_MS) || DEFAULT_RUN_LIMIT_MS);
  const tz = localTimeZone();
  const state: State = (await scheduledTasksStore.get(config, STATE_KEY)) ?? { version: 1, tasks: [], runs: [], decisions: [] };
  const queue: Array<{ taskId: string; trigger: ScheduledRun["trigger"] }> = [];
  let current: { taskId: string; abort: AbortController; done: Promise<void> } | null = null;
  let stopped = false;
  let writes = Promise.resolve();

  const persist = () => {
    const json = scheduledTasksStore.serialize(state);
    writes = writes.catch(() => {}).then(() => scheduledTasksStore.setSerialized(config, STATE_KEY, json, Date.now()));
    return writes;
  };
  const task = (id: string) => state.tasks.find((t) => t.id === id);
  const requireTask = (id: string) => task(id) ?? (() => { throw new ApiError(404, "task_not_found", "That scheduled task does not exist"); })();
  const isQueued = (id: string) => queue.some((q) => q.taskId === id);
  const taskState = (id: string) => (current?.taskId === id ? "running" : isQueued(id) ? "queued" : "idle");
  const addRun = (run: ScheduledRun) => {
    state.runs.unshift(run);
    state.runs.length = Math.min(state.runs.length, MAX_RUNS);
  };

  // Anything left running was cut off by the app closing; it is recorded, never retried.
  const startedAt = Date.now();
  for (const run of state.runs) {
    if (run.status !== "running") continue;
    Object.assign(run, { status: "interrupted", finishedAt: startedAt, error: "The app closed during this run" });
  }
  await persist();

  function view(t: ScheduledTask) {
    return {
      ...t,
      summary: describeSchedule(t.schedule),
      nextRuns: isActive(t) ? nextOccurrences(t.schedule, Date.now(), tz, 3) : [],
      state: taskState(t.id),
      lastRun: state.runs.find((r) => r.taskId === t.id) ?? null,
    };
  }

  /** The model the person was using in the chat where the task was saved. */
  async function modelOf(workspaceId: string, sessionId: string | undefined): Promise<ScheduledTask["model"]> {
    if (!sessionId) return null;
    try {
      const response = await options.fetch(new Request(
        `http://127.0.0.1:${config.port}/workspace/${encodeURIComponent(workspaceId)}/opencode/session/${encodeURIComponent(sessionId)}/message?limit=50`,
        { headers: { authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(10_000) },
      ));
      if (!response.ok) return null;
      const messages: unknown = await response.json();
      if (!Array.isArray(messages)) return null;
      for (const message of [...messages].reverse()) {
        const info = isRecord(message) && isRecord(message.info) ? message.info : null;
        const model = info && info.role === "user" && isRecord(info.model) ? info.model : null;
        if (!info || !model || typeof model.providerID !== "string" || typeof model.modelID !== "string") continue;
        const variant = typeof info.variant === "string" ? info.variant : typeof model.variant === "string" ? model.variant : undefined;
        return { providerId: model.providerID, modelId: model.modelID, ...(variant ? { variant } : {}) };
      }
    } catch { /* the run falls back to the engine default */ }
    return null;
  }

  function assertCanActivate(excluding?: string) {
    if (state.tasks.filter((t) => isActive(t) && t.id !== excluding).length >= MAX_ACTIVE_TASKS) {
      throw new ApiError(409, "too_many_tasks", `You can have at most ${MAX_ACTIVE_TASKS} active scheduled tasks. Pause or delete one first.`);
    }
  }
  function checkSchedule(schedule: Proposal["schedule"] & {}) {
    const problem = scheduleError(schedule, Date.now(), tz);
    if (problem) throw new ApiError(400, "invalid_schedule", problem);
  }
  /** Rebuild nextRunAt from now; a one-off whose time has passed is finished. */
  function reschedule(t: ScheduledTask) {
    t.nextRunAt = nextOccurrence(t.schedule, Date.now(), tz);
    t.done = t.nextRunAt === null;
  }

  async function apply(proposal: Proposal, context: { workspaceId: string; sourceSessionId?: string }) {
    const now = Date.now();
    if (proposal.action === "create") {
      if (!config.workspaces.some((w) => w.id === context.workspaceId)) throw new ApiError(404, "workspace_not_found", "Workspace not found");
      checkSchedule(proposal.schedule!);
      assertCanActivate();
      const schedule = anchorSchedule(proposal.schedule!, now);
      const created: ScheduledTask = {
        id: `sch_${shortId()}`, name: proposal.name!, prompt: proposal.prompt!, schedule,
        workspaceId: context.workspaceId, sourceSessionId: context.sourceSessionId ?? null,
        model: await modelOf(context.workspaceId, context.sourceSessionId),
        paused: false, done: false, nextRunAt: nextOccurrence(schedule, now, tz), createdAt: now, updatedAt: now,
      };
      state.tasks.push(created);
      return created;
    }
    const target = requireTask(proposal.taskId!);
    if (proposal.action === "delete") {
      if (current?.taskId === target.id) throw new ApiError(409, "task_running", "This task is running. Try again when it finishes.");
      state.tasks = state.tasks.filter((t) => t !== target);
      state.runs = state.runs.filter((r) => r.taskId !== target.id);
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i]!.taskId === target.id) queue.splice(i, 1);
    } else if (proposal.action === "pause") {
      target.paused = true;
    } else if (proposal.action === "resume") {
      if (target.paused) assertCanActivate(target.id);
      target.paused = false;
      reschedule(target);
    } else {
      if (proposal.name) target.name = proposal.name;
      if (proposal.prompt) target.prompt = proposal.prompt;
      if (proposal.schedule) {
        checkSchedule(proposal.schedule);
        if (target.done) assertCanActivate(target.id);
        target.schedule = anchorSchedule(proposal.schedule, now);
        reschedule(target);
      }
    }
    target.updatedAt = now;
    return target;
  }

  async function decide(proposalId: string, body: { decision: "save" | "cancel"; proposal?: unknown; workspaceId: string; sourceSessionId?: string }) {
    const recorded = state.decisions.find((d) => d.proposalId === proposalId);
    if (recorded) return { state: recorded.state, ...(recorded.taskId ? { taskId: recorded.taskId } : {}) };
    let taskId: string | null = null;
    if (body.decision === "save") {
      const parsed = proposalSchema.safeParse(body.proposal);
      if (!parsed.success) {
        const onSchedule = parsed.error.issues[0]?.path[0] === "schedule";
        throw new ApiError(400, onSchedule ? "invalid_schedule" : "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid proposal", parsed.error.issues);
      }
      taskId = (await apply(parsed.data, body)).id;
      if (parsed.data.action === "delete") taskId = parsed.data.taskId ?? null;
    }
    const decision = { proposalId, state: body.decision === "save" ? ("saved" as const) : ("cancelled" as const), taskId, at: Date.now() };
    state.decisions.push(decision);
    state.decisions.splice(0, Math.max(0, state.decisions.length - MAX_DECISIONS));
    await persist();
    return { state: decision.state, ...(taskId ? { taskId } : {}) };
  }

  async function execute(item: { taskId: string; trigger: ScheduledRun["trigger"] }, abort: AbortController) {
    const t = task(item.taskId);
    if (!t) return;
    const now = Date.now();
    const scheduledFor = item.trigger === "schedule" ? t.nextRunAt : null;
    if (item.trigger === "schedule") reschedule(t);
    const run: ScheduledRun = {
      id: `run_${shortId()}`, taskId: t.id, taskName: t.name, workspaceId: t.workspaceId, sessionId: null,
      trigger: item.trigger, scheduledFor, startedAt: now, finishedAt: null, status: "running", error: null, summary: null, refused: [],
    };
    addRun(run);
    await persist();
    let threadId: string | null = null;
    try {
      const client = createHeadlessThreadClient({
        baseUrl: `http://127.0.0.1:${config.port}`,
        workspaceId: t.workspaceId,
        token: config.token,
        pollIntervalMs: POLL_MS,
        // Scheduled runs are never auto-resumed by task recovery.
        fetch: (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set("x-harness-task-recovery", "off");
          return options.fetch(new Request(input, { ...init, headers }));
        },
      });
      const thread = await client.createThread({ title: `Scheduled: ${t.name}` });
      threadId = thread.id;
      run.sessionId = thread.id;
      await persist();
      autoModeStore.enable(thread.id, { unattended: true });
      const when = new Date(now).toLocaleString("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
      const accepted = await client.sendTurn(thread.id, {
        prompt: t.prompt,
        ...(t.model ? { model: t.model satisfies HeadlessThreadModel } : {}),
        agent: "harness-scheduled",
        system: `This is an unattended scheduled run of the task "${t.name}", started ${when} (${tz}). Nobody is watching: do not ask questions. Actions that need approval are refused automatically; skip them and continue. End with a short summary of what you did and anything you could not do.`,
        signal: abort.signal,
      });
      const result = await client.waitForThread(thread.id, { since: accepted, timeoutMs: runLimitMs, pollIntervalMs: POLL_MS, signal: abort.signal });
      run.summary = toTranscript(result.snapshot).finalAssistantText.trim().slice(0, 280) || null;
      if (result.outcome === "settled") run.status = "succeeded";
      else if (result.outcome === "failed") Object.assign(run, { status: "failed", error: result.terminalError?.message ?? "The run failed" });
      else if (result.outcome === "aborted") Object.assign(run, { status: "interrupted", error: "The app closed during this run" });
      else {
        await client.abortThread(thread.id).catch(() => undefined);
        Object.assign(run, { status: "timed_out", error: `Stopped after ${Math.round(runLimitMs / 60_000) || "<1"} minutes` });
      }
    } catch (error) {
      if (abort.signal.aborted) Object.assign(run, { status: "interrupted", error: "The app closed during this run" });
      else Object.assign(run, { status: "failed", error: (error instanceof Error ? error.message : String(error)).slice(0, 500) });
    } finally {
      if (threadId) {
        run.refused = (autoModeStore.get(threadId)?.refused ?? []) satisfies AutoModeRefusal[];
        autoModeStore.disable(threadId);
      }
      run.finishedAt = Date.now();
      await persist().catch(() => undefined);
    }
  }

  function pump() {
    if (stopped || current) return;
    const item = queue.shift();
    if (!item) return;
    const target = task(item.taskId);
    if (!target || (item.trigger === "schedule" && target.paused)) return pump();
    const abort = new AbortController();
    const done = execute(item, abort).finally(() => {
      current = null;
      pump();
    });
    current = { taskId: item.taskId, abort, done };
  }

  let ticking = false;
  async function tick() {
    // The token check avoids a launch race: the renderer pushes the gateway token after start.
    if (stopped || ticking || !options.ready() || (process.env.HARNESS_GATEWAY_BASE_URL && !gatewaySession.get())) return;
    ticking = true;
    try {
      const now = Date.now();
      let changed = false;
      for (const t of state.tasks) {
        if (!isActive(t) || t.nextRunAt === null || t.nextRunAt > now || isQueued(t.id) || current?.taskId === t.id) continue;
        const plan = planDue(t.schedule, t.nextRunAt, now, tz);
        changed = true;
        if (plan.skipped) {
          addRun({
            id: `run_${shortId()}`, taskId: t.id, taskName: t.name, workspaceId: t.workspaceId, sessionId: null, trigger: "schedule",
            scheduledFor: plan.skipped.to, startedAt: null, finishedAt: now, status: "skipped", error: "Skipped: the app was closed",
            summary: null, refused: [], skippedCount: plan.skipped.count,
          });
        }
        if (plan.runFor === null) {
          t.nextRunAt = plan.nextRunAt;
          t.done = plan.nextRunAt === null;
        } else {
          t.nextRunAt = plan.runFor;
          queue.push({ taskId: t.id, trigger: "schedule" });
        }
      }
      if (changed) await persist();
      pump();
    } finally {
      ticking = false;
    }
  }
  const timer = setInterval(() => void tick().catch(() => undefined), tickMs);
  timer.unref?.();
  void tick().catch(() => undefined);

  const service = {
    list: () => ({
      timeZone: tz,
      limits: { maxActive: MAX_ACTIVE_TASKS, minIntervalMinutes: MIN_INTERVAL_MINUTES },
      tasks: state.tasks.map(view),
      runs: state.runs,
      decisions: Object.fromEntries(state.decisions.map((d) => [d.proposalId, { state: d.state, taskId: d.taskId }])),
    }),
    decide,
    async runNow(taskId: string) {
      const t = requireTask(taskId);
      if (current?.taskId === t.id || isQueued(t.id)) throw new ApiError(409, "already_queued", "This task is already running or waiting to run");
      queue.push({ taskId: t.id, trigger: "manual" });
      pump();
    },
    async setPaused(taskId: string, paused: boolean) {
      const updated = await apply({ action: paused ? "pause" : "resume", taskId }, { workspaceId: "" });
      await persist();
      return view(updated);
    },
    async remove(taskId: string) {
      await apply({ action: "delete", taskId }, { workspaceId: "" });
      await persist();
    },
    async stop() {
      if (stopped) return writes;
      stopped = true;
      clearInterval(timer);
      current?.abort.abort();
      await current?.done.catch(() => undefined);
      await persist();
    },
  };
  coordinators.set(config, service);
  return service;
}

export type ScheduledTasksService = Awaited<ReturnType<typeof startScheduledTasks>>;
const coordinators = new WeakMap<ServerConfig, ScheduledTasksService>();
export const scheduledTasksForConfig = (config: ServerConfig) => coordinators.get(config);
