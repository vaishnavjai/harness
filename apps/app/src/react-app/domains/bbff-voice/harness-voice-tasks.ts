import { useMemo, useState, useSyncExternalStore } from "react";
import type { RunOutcome, VoiceTarget, VoiceTargetEvent } from "./voice-targets";

export const MAX_RUNNING_VOICE_TASKS = 3;
const TITLE_MAX = 48;
const NEEDS_PROMPT = { permission: "The task needs your approval", question: "The task has a question for you" } as const;

export type VoiceTaskStatus = "waiting" | "starting" | "running" | "needs_user" | "done" | "failed";
export type VoiceTaskNeeds = keyof typeof NEEDS_PROMPT;
export type VoiceTask = {
  number: number;
  title: string;
  workspaceId: string;
  sessionId: string | null;
  status: VoiceTaskStatus;
  needs?: VoiceTaskNeeds;
};

/** What the runner needs from the app; the session page implements it (harness-voice-engine.ts). */
export type VoiceTaskEngine = {
  /** False without a selected workspace. */
  canRun(): boolean;
  createSession(): Promise<{ id: string; workspaceId: string }>;
  /** Hands the text to the session's send queue; it goes out once the session is idle. Throws on failure. */
  enqueue(sessionId: string, text: string): void;
  /** Status and wait changes of one session; the returned function releases it. */
  watch(sessionId: string, onStatus: (status: "busy" | "idle") => void, onWaiting: (kind: VoiceTaskNeeds | null) => void): () => void;
  /** The assistant text of the session's last turn, or null. */
  finalText(sessionId: string): Promise<string | null>;
  reloadSessions(): void;
  /** The session on screen, if any. */
  focusedSession(): { id: string; title: string; workspaceId: string; busy: boolean } | null;
};

type Entry = VoiceTask & {
  /** Text not yet sent: the spoken task while it waits or starts. */
  text: string;
  sawBusy: boolean;
  /** Bumped on every enqueue, so a final-text read of an older turn is dropped. */
  turn: number;
  unwatch: (() => void) | null;
};

const isLive = (task: VoiceTask) => task.status === "starting" || task.status === "running" || task.status === "needs_user";

/** Runs each spoken task in its own background session, at most MAX_RUNNING_VOICE_TASKS at once. */
export class VoiceTaskRunner {
  engine: VoiceTaskEngine | null;
  private entries: Entry[] = [];
  private nextNumber = 1;
  private snapshot: readonly VoiceTask[] = [];
  private introNumber: number | null = null;
  private readonly changeListeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: VoiceTargetEvent) => void>();

  constructor(engine: VoiceTaskEngine | null) {
    this.engine = engine;
  }

  getSnapshot = () => this.snapshot;
  onChange = (listener: () => void) => {
    this.changeListeners.add(listener);
    return () => { this.changeListeners.delete(listener); };
  };
  onEvent = (listener: (event: VoiceTargetEvent) => void) => {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  };

  run(text: string, taskNumber?: number): RunOutcome {
    const engine = this.engine;
    if (taskNumber !== undefined) {
      const entry = this.entries.find((candidate) => candidate.number === taskNumber);
      if (!entry || (entry.status === "failed" && !entry.sessionId)) return { status: "no_task" };
      // No session yet (waiting or starting): the text joins the first send.
      if (!entry.sessionId) {
        entry.text += `\n\n${text}`;
        return { status: "queued", task: entry.number };
      }
      if (!engine) return { status: "no_workspace" };
      const live = isLive(entry);
      if (!this.send(engine, entry, text)) return { status: "started", task: entry.number };
      if (!live) {
        entry.status = "running";
        entry.needs = undefined;
        if (!entry.unwatch) this.watch(engine, entry);
        this.publish();
      }
      return { status: live ? "queued" : "started", task: entry.number };
    }
    // ponytail: nothing is created without a selected workspace; the agent is told no_workspace.
    if (!engine?.canRun()) return { status: "no_workspace" };
    const entry: Entry = {
      number: this.nextNumber++,
      title: text.slice(0, TITLE_MAX),
      workspaceId: "",
      sessionId: null,
      status: "waiting",
      text,
      sawBusy: false,
      turn: 0,
      unwatch: null,
    };
    this.entries.push(entry);
    // ponytail: a follow-up to a finished task can make a 4th task live; the cap only gates new tasks.
    if (this.liveCount() >= MAX_RUNNING_VOICE_TASKS) {
      this.publish();
      return { status: "queued", task: entry.number };
    }
    void this.start(engine, entry);
    return { status: "started", task: entry.number };
  }

  /** Registers the session on screen as the next task (voice start). */
  attach() {
    this.introNumber = null;
    const focused = this.engine?.focusedSession();
    if (!focused) return;
    let entry = this.entries.find((candidate) => candidate.sessionId === focused.id);
    if (!entry) {
      entry = {
        number: this.nextNumber++,
        title: focused.title,
        workspaceId: focused.workspaceId,
        sessionId: focused.id,
        status: focused.busy ? "running" : "done",
        text: "",
        sawBusy: focused.busy,
        turn: 0,
        unwatch: null,
      };
      this.entries.push(entry);
      if (focused.busy && this.engine) this.watch(this.engine, entry);
      this.publish();
    }
    this.introNumber = entry.number;
  }

  intro(): string | null {
    return this.introNumber === null
      ? null
      : `Task ${this.introNumber} is the session on screen. Use task_number ${this.introNumber} to add to it.`;
  }

  private liveCount() {
    return this.entries.filter(isLive).length;
  }

  private publish() {
    this.snapshot = this.entries.map(({ number, title, workspaceId, sessionId, status, needs }) => ({
      number, title, workspaceId, sessionId, status, ...(needs ? { needs } : {}),
    }));
    for (const listener of Array.from(this.changeListeners)) listener();
  }

  private emit(entry: Entry, event: VoiceTargetEvent) {
    for (const listener of Array.from(this.eventListeners)) listener({ ...event, task: entry.number });
  }

  /** Sends the text to the task's session queue; false (task failed) when that throws. */
  private send(engine: VoiceTaskEngine, entry: Entry, text: string) {
    entry.sawBusy = false; // the idle before the queued send goes out is not a finish
    entry.turn += 1;
    try {
      engine.enqueue(entry.sessionId!, text);
      return true;
    } catch {
      this.end(entry, { type: "failed", reason: "error" });
      return false;
    }
  }

  private async start(engine: VoiceTaskEngine, entry: Entry) {
    entry.status = "starting";
    this.publish();
    try {
      const created = await engine.createSession();
      entry.sessionId = created.id;
      entry.workspaceId = created.workspaceId;
      this.watch(engine, entry);
      if (!this.send(engine, entry, entry.text)) return;
      entry.status = "running";
      this.publish();
      engine.reloadSessions();
    } catch {
      this.end(entry, { type: "failed", reason: "error" });
    }
  }

  private watch(engine: VoiceTaskEngine, entry: Entry) {
    entry.unwatch = engine.watch(
      entry.sessionId!,
      (status) => this.onStatus(engine, entry, status),
      (kind) => this.onWaiting(entry, kind),
    );
  }

  private onStatus(engine: VoiceTaskEngine, entry: Entry, status: "busy" | "idle") {
    if (!isLive(entry)) return;
    if (status === "busy") {
      entry.sawBusy = true;
      return;
    }
    if (!entry.sawBusy || entry.needs) return;
    entry.sawBusy = false;
    const turn = entry.turn;
    void engine.finalText(entry.sessionId!).catch(() => null).then((text) => {
      if (entry.turn !== turn || !isLive(entry)) return;
      this.end(entry, text ? { type: "done", text } : { type: "failed", reason: "no_result" });
    });
  }

  private onWaiting(entry: Entry, kind: VoiceTaskNeeds | null) {
    if (!isLive(entry)) return;
    if (!kind) {
      if (entry.status === "needs_user") {
        entry.status = "running";
        entry.needs = undefined;
        this.publish();
      }
      return;
    }
    if (entry.needs === kind) return;
    entry.status = "needs_user";
    entry.needs = kind;
    this.publish();
    this.emit(entry, { type: "needs_user", prompt: NEEDS_PROMPT[kind] });
  }

  private end(entry: Entry, event: Extract<VoiceTargetEvent, { type: "done" | "failed" }>) {
    entry.unwatch?.();
    entry.unwatch = null;
    entry.status = event.type;
    entry.needs = undefined;
    this.publish();
    this.emit(entry, event);
    for (const next of this.entries) {
      if (this.liveCount() >= MAX_RUNNING_VOICE_TASKS) break;
      if (next.status === "waiting" && this.engine) void this.start(this.engine, next);
    }
  }
}

/** The voice target for Harness: one background session per spoken task. */
export function useHarnessVoiceTasks(
  engine: VoiceTaskEngine | null,
  available: boolean,
): VoiceTarget & { tasks: readonly VoiceTask[]; attach: () => void } {
  const [runner] = useState(() => new VoiceTaskRunner(engine));
  runner.engine = engine;
  const tasks = useSyncExternalStore(runner.onChange, runner.getSnapshot);
  return useMemo(() => ({
    available,
    busy: tasks.some(isLive),
    run: (text: string, taskNumber?: number) => runner.run(text, taskNumber),
    subscribe: runner.onEvent,
    // Leaving voice never stops a task.
    release: () => {},
    intro: () => runner.intro(),
    attach: () => runner.attach(),
    tasks,
  }), [available, runner, tasks]);
}
