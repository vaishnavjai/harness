import type { UIMessage } from "ai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { bbffChatEndpoint, type AccessTokenProvider } from "@/app/lib/bbff-session";
import { streamBbffChat } from "@/app/lib/bbff-stream-client";
import { isSupabaseConfigured, readSupabaseConfig } from "@/app/lib/supabase-config";
import type { UseBbffChatResult } from "../bbff-chat/use-bbff-chat";
import { findLastUserMessageIndex } from "../session/surface/session-admission-outcome";

/**
 * Provider-neutral voice targets: what a voice agent can hand work to.
 * A target never talks to a voice provider; the session layer calls `run` from a client tool
 * and listens to `subscribe`.
 */
export type VoiceTargetEvent = (
  | { type: "done"; text: string }
  | { type: "needs_user"; prompt: string }
  | { type: "failed"; reason: "stopped" | "error" | "no_result" | "session_closed" }
) & {
  /** Harness: the number of the task this is about. */
  task?: number;
};

export type RunOutcome = {
  status: "started" | "queued" | "added" | "busy" | "no_task" | "no_workspace";
  task?: number;
};

export type VoiceTarget = {
  available: boolean;
  busy: boolean;
  run(text: string, taskNumber?: number): RunOutcome;
  subscribe(listener: (event: VoiceTargetEvent) => void): () => void;
  release(): void;
  /** One line for the voice agent about what already exists (Harness: the session on screen). */
  intro?(): string | null;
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
    if (running.current || chatRef.current.streaming) return { status: "busy" } as const;
    running.current = true;
    stopped.current = false;
    text.current = "";
    void chatRef.current.sendMessage(request, { recordUser: false }).finally(() => {
      // Nothing was streamed (no token, not configured): the run ends here.
      if (!running.current) return;
      running.current = false;
      emit({ type: "failed", reason: "error" });
    });
    return { status: "started" } as const;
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

/**
 * Where a voice agent's questions are answered when the target does tasks instead of answering:
 * its events answer a waiting `ask`, never a task's.
 */
export type ChatBrain = {
  available: boolean;
  ask(question: string): RunOutcome;
  subscribe(listener: (event: VoiceTargetEvent) => void): () => void;
  /** Ends a running question and the conversation it belonged to. */
  release(): void;
};

/** The BBFF Chat brain for a voice session without the Chat page: no persona, nothing stored or synced. */
export function useHarnessChatBrain(tokenProvider: AccessTokenProvider, signedIn: boolean): ChatBrain {
  const { emit, subscribe } = useListeners();
  const sessionId = useRef<string | null>(null);
  const running = useRef<AbortController | null>(null);
  const text = useRef("");

  const ask = useCallback((question: string): RunOutcome => {
    if (running.current) return { status: "busy" };
    const request = new AbortController();
    running.current = request;
    text.current = "";
    sessionId.current ??= crypto.randomUUID();
    const finish = (event: VoiceTargetEvent) => {
      if (running.current !== request) return;
      running.current = null;
      emit(event);
    };
    void streamBbffChat({
      endpoint: bbffChatEndpoint(readSupabaseConfig()),
      getToken: () => tokenProvider.getToken(),
      message: question,
      sessionId: sessionId.current,
      signal: request.signal,
      onItem: (chunk) => {
        if (running.current === request) text.current += chunk;
      },
      onDone: () => {
        const reply = text.current.trim();
        finish(reply ? { type: "done", text: reply } : { type: "failed", reason: "no_result" });
      },
      onError: () => finish({ type: "failed", reason: "error" }),
    });
    return { status: "started" };
  }, [emit, tokenProvider]);

  const release = useCallback(() => {
    running.current?.abort();
    running.current = null;
    sessionId.current = null;
  }, []);

  const available = signedIn && isSupabaseConfigured(readSupabaseConfig());
  return useMemo(() => ({ available, ask, subscribe, release }), [available, ask, subscribe, release]);
}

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
