import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MAX_RUNNING_VOICE_TASKS, useHarnessVoiceTasks, VoiceTaskRunner, type VoiceTaskEngine, type VoiceTaskNeeds } from "../src/react-app/domains/bbff-voice/harness-voice-tasks";
import type { VoiceTargetEvent } from "../src/react-app/domains/bbff-voice/voice-targets";

type Watcher = { onStatus: (status: "busy" | "idle") => void; onWaiting: (kind: VoiceTaskNeeds | null) => void; released: boolean };

function fake(over: { canRun?: boolean; focused?: ReturnType<VoiceTaskEngine["focusedSession"]>; text?: string | null } = {}) {
  const log = {
    created: [] as string[],
    enqueued: [] as Array<[string, string]>,
    reloads: 0,
    watchers: new Map<string, Watcher>(),
    failCreate: false,
    createGate: null as Promise<void> | null,
    text: over.text === undefined ? "Result text." : over.text,
  };
  const engine: VoiceTaskEngine = {
    canRun: () => over.canRun ?? true,
    async createSession() {
      if (log.createGate) await log.createGate;
      if (log.failCreate) throw new Error("boom");
      const id = `s${log.created.length + 1}`;
      log.created.push(id);
      return { id, workspaceId: "ws1" };
    },
    enqueue: (id, text) => void log.enqueued.push([id, text]),
    watch(id, onStatus, onWaiting) {
      const watcher: Watcher = { onStatus, onWaiting, released: false };
      log.watchers.set(id, watcher);
      return () => { watcher.released = true; };
    },
    finalText: async () => log.text,
    reloadSessions: () => { log.reloads += 1; },
    focusedSession: () => over.focused ?? null,
  };
  const runner = new VoiceTaskRunner(engine);
  const events: VoiceTargetEvent[] = [];
  runner.onEvent((event) => events.push(event));
  return { runner, log, events };
}

const registered = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registered) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
afterAll(async () => {
  if (registered) await GlobalRegistrator.unregister();
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const statuses = (runner: VoiceTaskRunner) => runner.getSnapshot().map((task) => task.status);
async function finish(log: ReturnType<typeof fake>["log"], id: string) {
  log.watchers.get(id)!.onStatus("busy");
  log.watchers.get(id)!.onStatus("idle");
  await flush();
}

describe("VoiceTaskRunner", () => {
  test("three spoken tasks get numbers 1-3, each creates its own session in the selected workspace and enqueues its text once, without navigating", async () => {
    const { runner, log } = fake();
    expect(MAX_RUNNING_VOICE_TASKS).toBe(3);
    expect(["one", "two", "three"].map((text) => runner.run(text))).toEqual([
      { status: "started", task: 1 },
      { status: "started", task: 2 },
      { status: "started", task: 3 },
    ]);
    await flush();
    expect(log.created).toEqual(["s1", "s2", "s3"]);
    expect(log.enqueued).toEqual([["s1", "one"], ["s2", "two"], ["s3", "three"]]);
    expect(log.reloads).toBe(3);
    expect(runner.getSnapshot().map((task) => [task.number, task.title, task.workspaceId, task.sessionId, task.status])).toEqual([
      [1, "one", "ws1", "s1", "running"],
      [2, "two", "ws1", "s2", "running"],
      [3, "three", "ws1", "s3", "running"],
    ]);
  });

  test("a fourth task waits and starts on its own when one of the first three finishes", async () => {
    const { runner, log } = fake();
    for (const text of ["a", "b", "c"]) runner.run(text);
    expect(runner.run("d")).toEqual({ status: "queued", task: 4 });
    await flush();
    expect(statuses(runner)).toEqual(["running", "running", "running", "waiting"]);
    expect(log.created).toHaveLength(3);
    await finish(log, "s2");
    expect(statuses(runner)).toEqual(["running", "done", "running", "running"]);
    expect(log.enqueued.at(-1)).toEqual(["s4", "d"]);
  });

  test("a follow-up by number goes to that task's session queue: added while it runs and when it is done; an unknown number is no_task", async () => {
    const { runner, log } = fake();
    runner.run("first");
    await flush();
    expect(runner.run("also this", 1)).toEqual({ status: "added", task: 1 });
    expect(log.enqueued.at(-1)).toEqual(["s1", "also this"]);
    expect(runner.run("nope", 9)).toEqual({ status: "no_task" });
    await finish(log, "s1");
    expect(statuses(runner)).toEqual(["done"]);
    expect(runner.run("again", 1)).toEqual({ status: "added", task: 1 });
    expect(log.enqueued.at(-1)).toEqual(["s1", "again"]);
    expect(statuses(runner)).toEqual(["running"]);
    expect(log.created).toEqual(["s1"]);
  });

  test("idle after busy reports done with the turn text; idle without text reports failed no_result; the idle before the queued send is not done", async () => {
    const { runner, log, events } = fake();
    runner.run("one");
    await flush();
    log.watchers.get("s1")!.onStatus("idle"); // the session is idle before the drainer sent the draft
    await flush();
    expect(events).toEqual([]);
    expect(statuses(runner)).toEqual(["running"]);
    await finish(log, "s1");
    expect(events).toEqual([{ type: "done", text: "Result text.", task: 1 }]);
    expect(log.watchers.get("s1")!.released).toBe(true);

    log.text = null;
    runner.run("two");
    await flush();
    await finish(log, "s2");
    expect(events.at(-1)).toEqual({ type: "failed", reason: "no_result", task: 2 });
    expect(statuses(runner)).toEqual(["done", "failed"]);
  });

  test("an approval or question wait reports needs_user once per wait with a fixed line", async () => {
    const { runner, log, events } = fake();
    runner.run("deploy");
    await flush();
    const watcher = log.watchers.get("s1")!;
    watcher.onStatus("busy");
    watcher.onWaiting("permission");
    watcher.onWaiting("permission");
    expect(events).toEqual([{ type: "needs_user", prompt: "The task needs your approval", task: 1 }]);
    expect(runner.getSnapshot()[0]).toMatchObject({ status: "needs_user", needs: "permission" });
    watcher.onWaiting(null);
    expect(statuses(runner)).toEqual(["running"]);
    watcher.onWaiting("question");
    expect(events.at(-1)).toEqual({ type: "needs_user", prompt: "The task has a question for you", task: 1 });
    expect(events).toHaveLength(2);
  });

  test("a failed session create reports failed and frees the slot", async () => {
    const { runner, log, events } = fake();
    log.failCreate = true;
    runner.run("a");
    await flush();
    expect(events).toEqual([{ type: "failed", reason: "error", task: 1 }]);
    expect(statuses(runner)).toEqual(["failed"]);
    log.failCreate = false;
    for (const text of ["b", "c", "d"]) runner.run(text);
    await flush();
    expect(statuses(runner)).toEqual(["failed", "running", "running", "running"]);
  });

  test("with no workspace the run is no_workspace and nothing is created", async () => {
    const { runner, log } = fake({ canRun: false });
    expect(runner.run("x")).toEqual({ status: "no_workspace" });
    await flush();
    expect(log.created).toEqual([]);
    expect(runner.getSnapshot()).toEqual([]);
  });

  test("adding to a waiting task returns added and the text joins that task's first send", async () => {
    const { runner, log } = fake();
    let release!: () => void;
    log.createGate = new Promise<void>((resolve) => { release = resolve; });
    for (const text of ["one", "two", "three", "fourth"]) runner.run(text);
    expect(statuses(runner)).toEqual(["starting", "starting", "starting", "waiting"]);
    expect(runner.run("and more", 4)).toEqual({ status: "added", task: 4 });
    release();
    await flush();
    await finish(log, "s1");
    expect(log.enqueued.at(-1)).toEqual(["s4", "fourth\n\nand more"]);
  });

  test("adding to a running task returns added and enqueues; to a done task returns added and resumes it; to an unknown task returns no_task", async () => {
    const { runner, log } = fake();
    runner.run("first");
    await flush();
    expect(runner.run("while running", 1)).toEqual({ status: "added", task: 1 });
    expect(log.enqueued.at(-1)).toEqual(["s1", "while running"]);
    await finish(log, "s1");
    expect(statuses(runner)).toEqual(["done"]);
    expect(runner.run("resume", 1)).toEqual({ status: "added", task: 1 });
    expect(statuses(runner)).toEqual(["running"]);
    expect(log.enqueued.at(-1)).toEqual(["s1", "resume"]);
    expect(runner.run("nobody", 7)).toEqual({ status: "no_task" });
  });

  test("a 4th new task while three are live returns queued", () => {
    const { runner } = fake();
    for (const text of ["a", "b", "c"]) runner.run(text);
    expect(runner.run("d")).toEqual({ status: "queued", task: 4 });
  });

  test("the session on screen is registered as the next task at voice start, and intro names its number", async () => {
    const focused = { id: "on-screen", title: "Fix parser", workspaceId: "ws1", busy: true };
    const { runner, log } = fake({ focused });
    expect(runner.intro()).toBeNull();
    runner.attach();
    runner.attach(); // already a task: no second number
    expect(runner.getSnapshot()).toEqual([{ number: 1, title: "Fix parser", workspaceId: "ws1", sessionId: "on-screen", status: "running" }]);
    expect(runner.intro()).toBe("Task 1 is the session on screen. To add to it, use task number 1.");
    expect(runner.run("next")).toEqual({ status: "started", task: 2 });
    await flush();
    expect(log.created).toEqual(["s1"]);

    const idle = fake({ focused: { ...focused, busy: false } });
    idle.runner.attach();
    expect(idle.runner.getSnapshot()[0]?.status).toBe("done");
    const none = fake();
    none.runner.attach();
    expect(none.runner.intro()).toBeNull();
  });

  test("release never stops or clears a task", async () => {
    const { runner, log } = fake();
    const engine = runner.engine;
    const out = {} as { target: ReturnType<typeof useHarnessVoiceTasks> };
    function Probe() {
      out.target = useHarnessVoiceTasks(engine, true);
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { out.target.run("keep going"); await flush(); });
    out.target.release();
    await act(async () => { await flush(); });
    expect(out.target.tasks.map((task) => task.status)).toEqual(["running"]);
    expect(log.watchers.get("s1")!.released).toBe(false);
    await act(async () => { root.unmount(); });
  });
});
