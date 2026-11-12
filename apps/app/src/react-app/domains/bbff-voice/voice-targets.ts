import type { UIMessage } from "ai";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PendingPermission, PendingQuestion } from "@/app/types";
import type { UseBbffChatResult } from "../bbff-chat/use-bbff-chat";
import { findLastUserMessageIndex, type AdmissionOutcome } from "../session/surface/session-admission-outcome";

/**
 * Provider-neutral voice targets: what a voice agent can hand work to.
 * A target never talks to a voice provider; the session layer calls `run` from a client tool
 * and listens to `subscribe`.
 */
export type VoiceTargetEvent =
  | { type: "done"; text: string }
  | { type: "needs_user"; prompt: string }
  | { type: "failed"; reason: "stopped" | "error" | "no_result" | "session_closed" };

export type VoiceTarget = {
  available: boolean;
  busy: boolean;
  run(text: string): "started" | "queued" | "busy";
  subscribe(listener: (event: VoiceTargetEvent) => void): () => void;
  release(): void;
  record?(role: "user" | "assistant", text: string): void;
};

type Listener = (event: VoiceTargetEvent) => void;

function useListeners() {
  const [listeners] = useState(() => new Set<Listener>());
  const emit = useCallback((event: VoiceTargetEvent) => {
    for (const listener of Array.from(listeners)) listener(event);
  }, [listeners]);
  const subscribe = useCallback((listener: Listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [listeners]);
  return { emit, subscribe };
}

// ---- Chat -------------------------------------------------------------------------------

export type ChatVoiceSource = Pick<
  UseBbffChatResult,
  "sendMessage" | "appendVoiceTurn" | "stopStreaming" | "subscribeAssistantText" | "streaming" | "authStatus"
>;

export function useChatVoiceTarget(chat: ChatVoiceSource): VoiceTarget {
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const { emit, subscribe } = useListeners();
  const running = useRef(false);
  const stopped = useRef(false);
  const text = useRef("");

  useEffect(() => chat.subscribeAssistantText((event) => {
    if (!running.current) return;
    if (event.type === "start") text.current = "";
    else if (event.type === "delta") text.current += event.text;
    else {
      running.current = false;
      const reply = text.current.trim();
      if (event.type === "abort") emit({ type: "failed", reason: stopped.current ? "stopped" : "error" });
      else emit(reply ? { type: "done", text: reply } : { type: "failed", reason: "no_result" });
    }
  }), [chat.subscribeAssistantText, emit]);

  const run = useCallback((request: string) => {
    if (running.current || chatRef.current.streaming) return "busy" as const;
    running.current = true;
    stopped.current = false;
    text.current = "";
    void chatRef.current.sendMessage(request, { recordUser: false }).finally(() => {
      // Nothing was streamed (no token, not configured): the run ends here.
      if (!running.current) return;
      running.current = false;
      emit({ type: "failed", reason: "error" });
    });
    return "started" as const;
  }, [emit]);

  const release = useCallback(() => {
    stopped.current = true;
    chatRef.current.stopStreaming();
  }, []);
  const record = useCallback((role: "user" | "assistant", line: string) => chatRef.current.appendVoiceTurn(role, line), []);

  return {
    available: chat.authStatus === "signed_in",
    busy: chat.streaming || running.current,
    run,
    subscribe,
    release,
    record,
  };
}

// ---- Harness ----------------------------------------------------------------------------

const WAIT_PROMPT_MAX = 160;

/** The assistant text after the last user message (tools and reasoning skipped), or null. */
export function harnessTurnResult(messages: readonly UIMessage[]): string | null {
  const text = messages
    .slice(findLastUserMessageIndex(messages) + 1)
    .filter((message) => message.role === "assistant")
    .flatMap((message) => message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])))
    .join("\n\n")
    .trim();
  return text || null;
}

/** One short spoken line for an approval or a question: never the tool's arguments or file patterns. */
export function harnessWaitPrompt(permission: PendingPermission | null, question: PendingQuestion | null): string {
  const first = question?.questions[0];
  const line = question
    ? (first?.header || first?.question || "The task has a question for you").trim()
    : `The task needs your approval to use ${permission?.permission ?? "a tool"}`;
  return line.length > WAIT_PROMPT_MAX ? `${line.slice(0, WAIT_PROMPT_MAX - 1)}…` : line;
}

export type HarnessVoicePort = {
  sessionId: string;
  readonly busy: boolean;
  send(text: string): "started" | "queued";
  subscribe(listener: Listener): () => void;
};

// Ports of the focused BBFF session(s); the last one published is the focused one.
const ports = new Set<HarnessVoicePort>();
const portWatchers = new Set<() => void>();
let portVersion = 0;
const notifyPorts = () => {
  portVersion += 1;
  for (const watcher of Array.from(portWatchers)) watcher();
};
const subscribePorts = (watcher: () => void) => {
  portWatchers.add(watcher);
  return () => { portWatchers.delete(watcher); };
};
export const focusedHarnessPort = (): HarnessVoicePort | null => Array.from(ports).at(-1) ?? null;

export type HarnessVoicePortOptions = {
  /** Focused session in a BBFF build: only then a port exists. */
  enabled: boolean;
  sessionId: string;
  busy: boolean;
  messages: readonly UIMessage[];
  admission: AdmissionOutcome;
  permission: PendingPermission | null;
  question: PendingQuestion | null;
  /** Send as a new turn (session is idle). */
  send: (text: string) => void;
  /** Hold as a follow-up that runs after the current turn (session is busy). */
  queue: (text: string) => void;
};

/** Called by the focused session: publishes its send/queue and finish signals for voice. */
export function useHarnessVoicePort(options: HarnessVoicePortOptions): void {
  const latest = useRef(options);
  latest.current = options;
  const { emit, subscribe } = useListeners();
  const { enabled, sessionId, busy, permission, question } = options;

  useEffect(() => {
    if (!enabled) return;
    const port: HarnessVoicePort = {
      sessionId,
      get busy() { return latest.current.busy; },
      send(text) {
        if (latest.current.busy) {
          latest.current.queue(text);
          return "queued";
        }
        latest.current.send(text);
        return "started";
      },
      subscribe,
    };
    ports.add(port);
    notifyPorts();
    return () => {
      ports.delete(port);
      notifyPorts();
    };
  }, [enabled, sessionId, subscribe]);

  const previous = useRef({ busy, waitId: permission?.id ?? question?.id ?? null });
  useEffect(() => {
    const waitId = permission?.id ?? question?.id ?? null;
    const before = previous.current;
    previous.current = { busy, waitId };
    if (!enabled) return;
    if (busy !== before.busy) notifyPorts();
    if (waitId && waitId !== before.waitId) {
      emit({ type: "needs_user", prompt: harnessWaitPrompt(permission ?? null, question ?? null) });
    } else if (before.busy && !busy && !waitId) {
      const { messages, admission } = latest.current;
      const result = admission === "settled" ? harnessTurnResult(messages) : null;
      emit(result ? { type: "done", text: result } : { type: "failed", reason: "no_result" });
    }
  }, [busy, emit, enabled, permission, question]);
}

export function useHarnessVoiceTarget(options: { available: boolean; createTask: (text: string) => void }): VoiceTarget {
  useSyncExternalStore(subscribePorts, () => portVersion);
  const latest = useRef(options);
  latest.current = options;
  const { emit, subscribe } = useListeners();
  // port = null: a task was created and its session has not appeared yet.
  const run = useRef<{ port: HarnessVoicePort | null; stop: () => void } | null>(null);

  const end = useCallback(() => {
    run.current?.stop();
    run.current = null;
  }, []);
  const bind = useCallback((port: HarnessVoicePort) => {
    end();
    const stop = port.subscribe((event) => {
      emit(event);
      if (event.type !== "needs_user") end();
    });
    run.current = { port, stop };
  }, [emit, end]);

  useEffect(() => {
    const unwatch = subscribePorts(() => {
      const current = run.current;
      if (!current) return;
      if (!current.port) {
        const next = focusedHarnessPort();
        if (next) bind(next);
      } else if (!ports.has(current.port)) {
        end();
        emit({ type: "failed", reason: "session_closed" });
      }
    });
    return () => {
      unwatch();
      end();
    };
  }, [bind, emit, end]);

  const start = useCallback((text: string) => {
    const task = text.trim();
    if (!latest.current.available || !task || (run.current && !run.current.port)) return "busy" as const;
    const port = focusedHarnessPort();
    if (port) {
      const result = port.send(task);
      if (!run.current) bind(port);
      return result;
    }
    latest.current.createTask(task);
    run.current = { port: null, stop: () => {} };
    return "started" as const;
  }, [bind]);

  const port = focusedHarnessPort();
  return {
    available: options.available,
    busy: Boolean(run.current && !run.current.port) || Boolean(port?.busy),
    run: start,
    subscribe,
    // Leaving voice never stops a Harness task.
    release: () => {},
  };
}
