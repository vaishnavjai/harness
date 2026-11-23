import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sessionUserId } from "@/app/lib/bbff-personas";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";
import { createBbffVoiceApi, voiceErrorKey } from "@/app/lib/bbff-voice-api";
import { voiceOverrideFor } from "@/app/lib/bbff-voices";
import { t } from "@/i18n";
import { useLocal } from "@/react-app/kernel/local-provider";
import { BbffAgent, type AgentError, type AgentState, type AgentToolCall } from "./agent";
import { BbffPlayer } from "./player";
import type { ChatBrain, VoiceTarget, VoiceTargetEvent } from "./voice-targets";

// Spoken words that end the voice session. They are matched against the WHOLE finished
// utterance (lower case, punctuation and extra spaces removed), so "don't stop" or "stop
// the timer" do not end it.
const SLEEP_PHRASES = new Set([
  "stop",
  "pause",
  "stop listening",
  "go to sleep",
  "goodbye",
  "bye",
  "that's all",
  "thats all",
  "exit voice",
  "never mind",
  "nevermind",
]);

export function isSleepPhrase(text: string): boolean {
  const normalized = text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[.,!?;:]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return SLEEP_PHRASES.has(normalized);
}

/** How long a Chat tool call waits for its reply before the agent is told "still_running" (ms). */
export const voiceDeadlines = { chat: 45_000 };

const REQUEST_MAX = 4000;
const RESULT_MAX = 1500;
const CONTEXT_LINES = 6;
const CONTEXT_LINE_MAX = 300;
/** Harness tool calls accepted per new user utterance (several tasks in one sentence). */
const HARNESS_CALLS_PER_UTTERANCE = 3;
const VAD_SPEAKING = 0.5;
const UPDATE_PREFIX = "[app update, not from the user]";

export type BbffVoiceMode = "idle" | "starting" | "listening" | "thinking" | "speaking";
export type BbffVoiceKind = "chat" | "harness";

/** What the agent is told at the start of a session. */
export type VoiceInit = {
  personaName?: string;
  personaInstructions?: string;
  /** The persona's greeting; empty uses the app's own line. */
  firstLine?: string;
  /** The recent thread, oldest first; only the last few lines are sent. */
  context?: Array<{ role: "user" | "assistant"; text: string }>;
};

export type UseBbffVoiceOptions = {
  /** Where real work goes: the BBFF chat or the Harness session. */
  target: VoiceTarget;
  mode: BbffVoiceKind;
  /** Answers `ask_bbff` when the target does tasks (Harness); without it the target's own events answer. */
  brain?: ChatBrain;
  /** Read when voice starts. */
  init: () => VoiceInit;
  /** False when the selected persona has voice turned off: a running session ends. */
  speakEnabled: boolean;
  /** The same provider the chat uses; defaults to the shared one. */
  tokenProvider?: AccessTokenProvider;
  /** Text of the target's current error line, shown in the overlay too (the page is behind it). */
  errorText?: string | null;
};

export type UseBbffVoiceResult = {
  active: boolean;
  mode: BbffVoiceMode;
  /** True while the service hears the user talking. */
  userSpeaking: boolean;
  interimText: string;
  /** One short line: a limit, "voice isn't set up", a microphone problem, or the target's own error. */
  notice: string | null;
  analyser: AnalyserNode | null;
  /** Listening could not start or was lost: enterVoice() tries again (even while the last sentence is still playing). */
  canRetry: boolean;
  /** Call it from the click handler (the audio context and the microphone prompt need the user gesture). Calling it again after a failed start retries. */
  enterVoice: () => Promise<void>;
  /** Safe to call at any time; a later wake-word job can call it too. */
  exitVoice: () => void;
};

type ToolPayload = { status: string; text?: string; task?: number };

function agentErrorKey(error: unknown): string {
  const failure = error as Partial<AgentError> | null;
  if (failure?.reason === "voice") return voiceErrorKey(failure.voiceError);
  if (failure?.reason) return `bbff_voice.error_${failure.reason}`;
  return "bbff_voice.error_server";
}

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);
/** Results are data for the agent; they must not be able to close their own marker. */
const asData = (text: string) => clip(text, RESULT_MAX).replace(/<\/?result>/gi, "");

function payloadOf(event: VoiceTargetEvent): ToolPayload {
  if (event.type === "done") return { status: "done", text: clip(event.text, RESULT_MAX) };
  if (event.type === "needs_user") return { status: "needs_user", text: clip(event.prompt, RESULT_MAX) };
  return { status: "failed", text: event.reason };
}

/** The app update the agent gets for an event nobody was waiting for. */
function updateOf(event: VoiceTargetEvent): string {
  const task = event.task === undefined ? null : `Task ${event.task}`;
  if (event.type === "done") {
    return `${UPDATE_PREFIX} ${task ? `${task} finished. ` : ""}<result>${asData(event.text)}</result> Give a one or two sentence spoken summary.`;
  }
  if (event.type === "needs_user") {
    return `${UPDATE_PREFIX} ${task ?? "The request"} is waiting for the user on screen: ${asData(event.prompt)}. They must click; you cannot approve or answer for them.`;
  }
  return `${UPDATE_PREFIX} ${task ?? "The request"} did not finish (${event.reason}). Tell the user in one short sentence.`;
}

/** The client tools each screen accepts, with the parameter that carries the spoken request. */
const TOOL_REQUEST_KEY: Record<BbffVoiceKind, Record<string, string>> = {
  chat: { ask_bbff: "request" },
  harness: { run_harness_task: "task", add_to_harness_task: "task", ask_bbff: "request" },
};

/** A task number from the agent: a whole number 1..999, or a numeric string of one. */
function taskNumberOf(raw: unknown): number | null {
  const value = typeof raw === "string" && /^\d{1,3}$/.test(raw.trim()) ? Number(raw) : raw;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 999 ? value : null;
}

export function useBbffVoice(options: UseBbffVoiceOptions): UseBbffVoiceResult {
  const tokenProvider = useMemo(
    () => options.tokenProvider ?? getSharedAccessTokenProvider(),
    [options.tokenProvider],
  );
  const api = useMemo(() => createBbffVoiceApi({ tokenProvider }), [tokenProvider]);

  const [active, setActive] = useState(false);
  const [agentState, setAgentState] = useState<AgentState>("idle");
  const [interimText, setInterimText] = useState("");
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { bbffVoice } = useLocal().prefs;
  const bbffVoiceRef = useRef(bbffVoice);
  bbffVoiceRef.current = bbffVoice;
  const activeRef = useRef(false);
  const agentStateRef = useRef<AgentState>("idle");
  const userSpeakingRef = useRef(false);
  const userIdRef = useRef<string | null>(null);
  /** Transcripts heard / transcripts a tool call has used; the difference gates tool calls. */
  const gateRef = useRef({ heard: 0, used: 0, left: 0, lastUpdate: "" });
  /** The tool call waiting for its target (at most one). */
  const pendingRef = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** App updates waiting for the speaker to be quiet. */
  const updatesRef = useRef<string[]>([]);
  const exitRef = useRef<() => void>(() => undefined);
  const handlersRef = useRef({
    transcript: (_text: string) => {},
    response: (_text: string) => {},
    tool: (_call: AgentToolCall) => {},
    reply: (_event: VoiceTargetEvent) => {},
    update: (_event: VoiceTargetEvent) => {},
    flush: () => {},
    failed: (_error: AgentError) => {},
  });

  const player = useMemo(() => new BbffPlayer({ onPlaying: setPlaying }), []);
  const agent = useMemo(
    () =>
      new BbffAgent(api, player, {
        onState: (state) => {
          agentStateRef.current = state;
          setAgentState(state);
        },
        onUserTranscript: (text) => handlersRef.current.transcript(text),
        onAgentResponse: (text) => handlersRef.current.response(text),
        onVad: (score) => {
          const speaking = score > VAD_SPEAKING;
          userSpeakingRef.current = speaking;
          setUserSpeaking(speaking);
        },
        onToolCall: (call) => handlersRef.current.tool(call),
        onEnded: () => exitRef.current(),
        onError: (error) => handlersRef.current.failed(error),
      }),
    [api, player],
  );

  const clearPending = () => {
    const pending = pendingRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRef.current = null;
    setThinking(false);
  };

  const answer = (id: string, payload: ToolPayload, isError = false) =>
    agent.sendToolResult(id, JSON.stringify(payload), isError);

  /** Sends the waiting app updates as one message, once nobody is speaking. */
  handlersRef.current.flush = () => {
    if (!activeRef.current || updatesRef.current.length === 0) return;
    if (player.isPlaying || userSpeakingRef.current || pendingRef.current) return;
    const text = updatesRef.current.splice(0).join("\n\n");
    gateRef.current.lastUpdate = text;
    agent.sendUserMessage(text);
  };

  // The connection was lost: nothing can be answered or told any more.
  handlersRef.current.failed = (error) => {
    clearPending();
    updatesRef.current = [];
    setInterimText("");
    setUserSpeaking(false);
    userSpeakingRef.current = false;
    setNotice(t(agentErrorKey(error)));
  };

  // A finished user utterance: a sleep phrase ends the session; anything else goes into the thread.
  handlersRef.current.transcript = (text) => {
    if (!activeRef.current) return;
    if (text === gateRef.current.lastUpdate.trim()) return; // our own injected text is never the user
    setInterimText(text);
    if (isSleepPhrase(text)) {
      exitRef.current();
      return;
    }
    optionsRef.current.target.record?.("user", text);
    gateRef.current.heard += 1;
  };

  handlersRef.current.response = (text) => {
    if (!activeRef.current) return;
    setInterimText("");
    optionsRef.current.target.record?.("assistant", text);
  };

  handlersRef.current.tool = (call) => {
    if (!activeRef.current) return;
    const { mode, target, brain } = optionsRef.current;
    const refuse = (text: string) => answer(call.id, { status: "failed", text }, true);
    const requestKey = TOOL_REQUEST_KEY[mode][call.name];
    if (!requestKey) return refuse("not available on this screen");
    const raw = call.parameters[requestKey];
    const request = typeof raw === "string" ? raw.trim() : "";
    if (!request || request.length > REQUEST_MAX) return refuse("invalid request");
    const asking = call.name === "ask_bbff";
    const rawNumber = call.parameters.task_number;
    const numbered = mode === "harness" && !asking && !(call.name === "run_harness_task" && rawNumber == null);
    const taskNumber = numbered ? taskNumberOf(rawNumber) : undefined;
    if (taskNumber === null) return refuse("invalid task number");
    // Only a new final utterance of the user opens the gate; injected updates and tool output never do.
    const gate = gateRef.current;
    if (gate.heard > gate.used) {
      gate.used = gate.heard;
      gate.left = mode === "harness" ? HARNESS_CALLS_PER_UTTERANCE : 1;
    }
    if (gate.left <= 0) return refuse("the user has not asked for this");
    gate.left -= 1;
    const asked = asking && brain;
    if (!(asked ? asked.available : target.available)) return refuse("unavailable");
    const outcome = asked ? asked.ask(request) : target.run(request, taskNumber);
    // Task calls are answered at once; only a question without a task waits for its reply.
    if (outcome.status !== "started" || outcome.task !== undefined) return answer(call.id, outcome);
    clearPending();
    pendingRef.current = {
      id: call.id,
      timer: setTimeout(() => {
        pendingRef.current = null;
        setThinking(false);
        answer(call.id, { status: "still_running" });
        handlersRef.current.flush();
      }, voiceDeadlines.chat),
    };
    setThinking(true);
  };

  // What answers a waiting question: the target's own events, or the brain's when the target does tasks.
  handlersRef.current.reply = (event) => {
    if (!activeRef.current) return;
    const pending = pendingRef.current;
    if (pending) {
      clearPending();
      answer(pending.id, payloadOf(event));
      return;
    }
    handlersRef.current.update(event);
  };

  handlersRef.current.update = (event) => {
    if (!activeRef.current) return;
    updatesRef.current.push(updateOf(event));
    handlersRef.current.flush();
  };

  const exitVoice = useCallback(() => {
    const wasActive = activeRef.current;
    activeRef.current = false;
    userIdRef.current = null;
    clearPending();
    updatesRef.current = [];
    agent.stop();
    player.dispose(); // silence, and give the audio context back; the next session makes a new one inside its click
    setAnalyser(null);
    if (wasActive) {
      optionsRef.current.target.release();
      optionsRef.current.brain?.release();
    }
    agentStateRef.current = "idle";
    setAgentState("idle");
    setActive(false);
    setInterimText("");
    setUserSpeaking(false);
    userSpeakingRef.current = false;
    setNotice(null);
    // clearPending only touches refs and a state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, player]);
  exitRef.current = exitVoice;

  const enterVoice = useCallback(async () => {
    if (activeRef.current && agentStateRef.current !== "error") return;
    activeRef.current = true;
    agentStateRef.current = "starting";
    setAgentState("starting");
    setActive(true);
    setNotice(null);
    setInterimText("");
    setUserSpeaking(false);
    userSpeakingRef.current = false;
    gateRef.current = { heard: 0, used: 0, left: 0, lastUpdate: "" };
    updatesRef.current = [];
    try {
      // The first, synchronous part of this call runs inside the click handler.
      await player.ensureContext();
      setAnalyser(player.analyser);
    } catch {
      setNotice(t("bbff_voice.error_audio_unavailable"));
    }
    const session = await tokenProvider.getSession().catch(() => null);
    if (!activeRef.current) return;
    const userId = sessionUserId(session);
    if (!userId) {
      exitRef.current();
      return;
    }
    userIdRef.current = userId;
    const { mode, init } = optionsRef.current;
    const start = init();
    const dynamicVariables = {
      mode,
      persona_name: start.personaName ?? "",
      persona_instructions: clip(start.personaInstructions ?? "", REQUEST_MAX),
      first_line: start.firstLine?.trim() || t(`bbff_voice.first_line_${mode}`),
    };
    const voiceOverride = voiceOverrideFor(bbffVoiceRef.current);
    try {
      await agent.start({ dynamicVariables, ...(voiceOverride ? { voiceOverride } : {}) });
      const lines = (start.context ?? [])
        .slice(-CONTEXT_LINES)
        .map((line) => `${line.role}: ${clip(line.text.replace(/\s+/g, " "), CONTEXT_LINE_MAX)}`);
      const update = [
        lines.length > 0 ? `Recent conversation, for context only (not a request):\n${lines.join("\n")}` : null,
        optionsRef.current.target.intro?.(),
      ].filter(Boolean).join("\n\n");
      if (activeRef.current && agent.currentState === "listening" && update) agent.sendContextualUpdate(update);
    } catch (error) {
      if (activeRef.current) setNotice(t(agentErrorKey(error)));
    }
  }, [agent, player, tokenProvider]);

  // Replies reach the waiting tool call or become an update. With a brain, the target's events never answer a question.
  const { target, brain } = options;
  const replySource = brain ?? target;
  const replySubscribe = replySource.subscribe;
  const updateSubscribe = brain ? target.subscribe : null;
  useEffect(() => {
    if (!active) return undefined;
    return replySubscribe((event) => handlersRef.current.reply(event));
  }, [active, replySubscribe]);
  useEffect(() => {
    if (!active || !updateSubscribe) return undefined;
    return updateSubscribe((event) => handlersRef.current.update(event));
  }, [active, updateSubscribe]);

  // Updates wait for a quiet speaker: try again when the agent or the user stops talking.
  useEffect(() => {
    if (!playing && !userSpeaking) handlersRef.current.flush();
  }, [playing, userSpeaking]);

  // Signed out, a different user, or a persona without voice: everything stops.
  const available = options.target.available;
  useEffect(() => {
    if (active && !available) exitRef.current();
  }, [active, available]);

  useEffect(() => {
    if (active && !options.speakEnabled) exitRef.current();
  }, [active, options.speakEnabled]);

  useEffect(() => {
    if (!active) return undefined;
    return tokenProvider.subscribe((session) => {
      const next = sessionUserId(session);
      if (next === null) {
        exitRef.current();
      } else if (userIdRef.current !== null && next !== userIdRef.current) {
        exitRef.current();
      }
    });
  }, [active, tokenProvider]);

  // The window is closing or reloading.
  useEffect(() => {
    if (!active) return undefined;
    const stop = () => exitRef.current();
    window.addEventListener("pagehide", stop);
    window.addEventListener("beforeunload", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("beforeunload", stop);
    };
  }, [active]);

  // Leaving the page (route change) or replacing the engines releases the microphone and the audio context.
  useEffect(
    () => () => {
      activeRef.current = false;
      const pending = pendingRef.current;
      if (pending) clearTimeout(pending.timer);
      pendingRef.current = null;
      agent.stop();
      player.dispose();
    },
    [agent, player],
  );

  let mode: BbffVoiceMode = "idle";
  if (active) {
    if (playing) mode = "speaking";
    else if (thinking) mode = "thinking";
    else if (agentState === "listening") mode = "listening";
    else if (agentState === "starting") mode = "starting";
  }

  return {
    active,
    mode,
    userSpeaking,
    interimText,
    notice: notice ?? (active ? (options.errorText ?? null) : null),
    analyser,
    canRetry: active && agentState === "error",
    enterVoice,
    exitVoice,
  };
}
