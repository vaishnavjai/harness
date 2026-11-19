// The voice agent session: the microphone is turned into 16 kHz mono 16-bit PCM and
// streamed as JSON messages over a WebSocket that is opened with a short-lived signed
// URL from our own Edge Function. The agent's audio, transcripts and tool calls come
// back on the same socket (audio goes to the BbffPlayer).
//
// Privacy: nothing in this file logs or throws a transcript, a signed URL or audio.
// Errors carry a short reason only.

import type { BbffVoiceApi } from "@/app/lib/bbff-voice-api";
import type { BbffVoiceOverride } from "@/app/lib/bbff-voices";
import { createPcmFramer } from "./pcm";
import type { BbffPlayer } from "./player";

export const AGENT_TARGET_RATE = 16000;
export const WORKLET_FILE = "pcm-worklet.js";
const AUDIO_FORMAT = "pcm_16000";
const SCRIPT_PROCESSOR_BLOCK = 2048;
/** A signed URL used long after it was minted (permission prompt) is replaced first. */
const SESSION_MAX_AGE_MS = 20_000;
const CONNECT_TIMEOUT_MS = 10_000;
const WS_CONNECTING = 0;
const WS_OPEN = 1;
const NORMAL_CLOSE = 1000;

export type AgentState = "idle" | "starting" | "listening" | "error";
export type AgentPath = "worklet" | "script-processor";
export type AgentFailureReason = "mic_denied" | "mic_missing" | "mic_failed" | "socket_failed" | "voice" | "unavailable";

export class AgentError extends Error {
  reason: AgentFailureReason;
  /** The failed session call, when `reason` is "voice". */
  voiceError?: unknown;

  constructor(reason: AgentFailureReason, voiceError?: unknown) {
    super(`Voice listening failed: ${reason}`);
    this.name = "AgentError";
    this.reason = reason;
    this.voiceError = voiceError;
  }
}

export type AgentToolCall = { id: string; name: string; parameters: Record<string, unknown> };

export type AgentEvents = {
  onState?: (state: AgentState) => void;
  /** A finished user utterance (the service sends final transcripts only). */
  onUserTranscript?: (text: string) => void;
  /** What the agent said (its text). */
  onAgentResponse?: (text: string) => void;
  /** Voice activity score of the user's microphone, 0..1. */
  onVad?: (score: number) => void;
  onToolCall?: (call: AgentToolCall) => void;
  /** The service closed the socket normally (the agent ended the call). */
  onEnded?: () => void;
  /** A failure after start() resolved (the socket dropped). start() itself rejects instead. */
  onError?: (error: AgentError) => void;
};

export type AgentOptions = {
  now?: () => number;
  connectTimeoutMs?: number;
};

export type AgentStart = { dynamicVariables: Record<string, string>; voiceOverride?: BbffVoiceOverride };

/** Where the worklet file lives: next to index.html, whatever the page URL (file:// in the packaged app). */
export function workletUrl(): string {
  const base = typeof document !== "undefined" && document.baseURI ? document.baseURI : globalThis.location?.href;
  return new URL(WORKLET_FILE, base).href;
}

function audioContextConstructor(): typeof AudioContext | null {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function micFailure(error: unknown): AgentError {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return new AgentError("mic_denied");
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return new AgentError("mic_missing");
  return new AgentError("mic_failed");
}

function toBase64(frame: ArrayBuffer): string {
  const bytes = new Uint8Array(frame);
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function pcmFromBase64(data: string): Int16Array | null {
  try {
    const text = atob(data);
    const bytes = new Uint8Array(text.length - (text.length % 2));
    for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
    return new Int16Array(bytes.buffer);
  } catch {
    return null;
  }
}

type Resources = {
  stream?: MediaStream;
  ctx?: AudioContext;
  source?: MediaStreamAudioSourceNode;
  node?: AudioWorkletNode;
  processor?: ScriptProcessorNode;
  ws?: WebSocket;
  /** The agent said it speaks pcm_16000 both ways: audio may flow. */
  ready?: boolean;
};

function release(res: Resources): void {
  res.ready = false;
  if (res.node) {
    try { res.node.port.onmessage = null; } catch { /* already gone */ }
    try { res.node.disconnect(); } catch { /* already disconnected */ }
    try { res.node.port.close?.(); } catch { /* already closed */ }
  }
  if (res.processor) {
    try { res.processor.onaudioprocess = null; } catch { /* already gone */ }
    try { res.processor.disconnect(); } catch { /* already disconnected */ }
  }
  try { res.source?.disconnect(); } catch { /* already disconnected */ }
  res.stream?.getTracks().forEach((track) => {
    try { track.stop(); } catch { /* already stopped */ }
  });
  const ws = res.ws;
  if (ws && (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING)) {
    try { ws.close(); } catch { /* socket closing */ }
  }
  const ctx = res.ctx;
  if (ctx && ctx.state !== "closed") {
    try {
      void Promise.resolve(ctx.close()).catch(() => undefined);
    } catch { /* already closed */ }
  }
}

export class BbffAgent {
  private state: AgentState = "idle";
  private attempt = 0;
  private current: Resources | null = null;
  private abort: AbortController | null = null;
  private lastPath: AgentPath | null = null;
  /** Agent audio with an event id up to this one belongs to a reply that was interrupted. */
  private lastInterrupt = -1;
  private readonly now: () => number;
  private readonly connectTimeoutMs: number;

  constructor(
    private readonly api: Pick<BbffVoiceApi, "fetchAgentSession">,
    private readonly player: Pick<BbffPlayer, "play" | "interrupt">,
    private readonly events: AgentEvents = {},
    options: AgentOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  }

  get currentState(): AgentState {
    return this.state;
  }

  /** Which capture path the last start used. */
  get path(): AgentPath | null {
    return this.lastPath;
  }

  private setState(next: AgentState): void {
    if (this.state === next) return;
    this.state = next;
    this.events.onState?.(next);
  }

  /**
   * Signed URL first, then microphone, then audio graph, then socket. Resolves once the agent has said
   * it speaks pcm_16000 both ways; rejects with an AgentError (everything it opened is released first).
   * Resolves quietly when stop() cancelled it. Call it from the click handler: the microphone prompt
   * needs the user gesture.
   */
  async start(init: AgentStart): Promise<void> {
    if (this.state === "starting" || this.state === "listening") return;
    const attempt = ++this.attempt;
    const stale = () => attempt !== this.attempt;
    const abort = new AbortController();
    this.abort = abort;
    const res: Resources = {};
    this.current = res;
    this.lastInterrupt = -1;
    this.setState("starting");

    try {
      // 1. Signed URL.
      let signedUrl: string;
      let signedAt: number;
      try {
        signedUrl = (await this.api.fetchAgentSession(abort.signal)).signedUrl;
        signedAt = this.now();
      } catch (error) {
        if (stale()) return;
        throw new AgentError("voice", error);
      }
      if (stale()) return;

      // 2. Microphone.
      const mediaDevices = globalThis.navigator?.mediaDevices;
      if (!mediaDevices?.getUserMedia) throw new AgentError("mic_failed");
      let stream: MediaStream;
      try {
        stream = await mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch (error) {
        if (stale()) return;
        throw micFailure(error);
      }
      res.stream = stream;
      if (stale()) {
        release(res);
        return;
      }

      // 3. Audio graph: the worklet, or the ScriptProcessor when the worklet cannot be loaded.
      const Ctor = audioContextConstructor();
      if (!Ctor) throw new AgentError("mic_failed");
      try {
        res.ctx = new Ctor();
        if (res.ctx.state === "suspended") await res.ctx.resume();
      } catch {
        throw new AgentError("mic_failed");
      }
      if (stale()) {
        release(res);
        return;
      }
      const ctx = res.ctx;
      const send = (frame: ArrayBuffer) => {
        const ws = res.ws;
        if (res.ready && ws && ws.readyState === WS_OPEN) ws.send(JSON.stringify({ user_audio_chunk: toBase64(frame) }));
      };
      // Whether Chromium loads a worklet module from file:// was never observed, so any failure here falls back.
      let node: AudioWorkletNode | null = null;
      try {
        if (typeof AudioWorkletNode === "undefined" || !ctx.audioWorklet) throw new Error("no worklet");
        await ctx.audioWorklet.addModule(workletUrl());
        node = new AudioWorkletNode(ctx, "pcm-worklet", {
          processorOptions: { targetRate: AGENT_TARGET_RATE },
          numberOfInputs: 1,
          numberOfOutputs: 0,
        });
      } catch {
        node = null;
      }
      if (stale()) {
        release(res);
        return;
      }
      try {
        res.source = ctx.createMediaStreamSource(stream);
        if (node) {
          res.node = node;
          node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => send(ev.data);
          res.source.connect(node);
          this.lastPath = "worklet";
        } else {
          const framer = createPcmFramer(ctx.sampleRate, AGENT_TARGET_RATE);
          const processor = ctx.createScriptProcessor(SCRIPT_PROCESSOR_BLOCK, 1, 1);
          res.processor = processor;
          processor.onaudioprocess = (ev) => {
            for (const frame of framer.push(ev.inputBuffer.getChannelData(0))) send(frame);
          };
          res.source.connect(processor);
          // A ScriptProcessor only runs while it is connected onward; it writes silence, so nothing is played.
          processor.connect(ctx.destination);
          this.lastPath = "script-processor";
        }
      } catch {
        throw new AgentError("mic_failed");
      }

      // 4. A signed URL minted long ago (slow permission prompt) is replaced before it is used.
      if (this.now() - signedAt > SESSION_MAX_AGE_MS) {
        try {
          signedUrl = (await this.api.fetchAgentSession(abort.signal)).signedUrl;
        } catch (error) {
          if (stale()) {
            release(res);
            return;
          }
          throw new AgentError("voice", error);
        }
        if (stale()) {
          release(res);
          return;
        }
      }

      // 5. Socket: the signed URL as it is, no sub-protocol. The first message carries the dynamic
      // variables; listening starts once the agent confirms its audio formats.
      const SocketCtor = (globalThis as unknown as { WebSocket?: typeof WebSocket }).WebSocket;
      if (!SocketCtor) throw new AgentError("socket_failed");
      let ws: WebSocket;
      try {
        ws = new SocketCtor(signedUrl);
      } catch {
        throw new AgentError("socket_failed");
      }
      res.ws = ws;

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new AgentError("socket_failed")), this.connectTimeoutMs);
        const fail = (error: AgentError) => {
          clearTimeout(timer);
          reject(error);
        };
        ws.addEventListener("open", () => {
          try {
            ws.send(
              JSON.stringify({
                type: "conversation_initiation_client_data",
                dynamic_variables: init.dynamicVariables,
                ...(init.voiceOverride ? { conversation_config_override: init.voiceOverride } : {}),
              }),
            );
          } catch {
            fail(new AgentError("socket_failed"));
          }
        });
        ws.addEventListener("message", (ev) => {
          if (stale()) return;
          if (res.ready) {
            this.handleMessage(ev.data);
            return;
          }
          const metadata = parse(ev.data);
          if (metadata?.type !== "conversation_initiation_metadata") return;
          const formats = (metadata.conversation_initiation_metadata_event ?? {}) as Record<string, unknown>;
          if (formats.agent_output_audio_format !== AUDIO_FORMAT || formats.user_input_audio_format !== AUDIO_FORMAT) {
            fail(new AgentError("unavailable"));
            return;
          }
          res.ready = true;
          clearTimeout(timer);
          resolve();
        });
        ws.addEventListener("error", () => fail(new AgentError("socket_failed")));
        ws.addEventListener("close", () => fail(new AgentError("socket_failed")));
        abort.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (stale()) {
        release(res);
        return;
      }

      const dropped = (ev: Event) => {
        if (stale() || this.state !== "listening") return;
        this.attempt++;
        release(res);
        this.current = null;
        if ((ev as CloseEvent).code === NORMAL_CLOSE) {
          this.setState("idle");
          this.events.onEnded?.();
        } else {
          this.setState("error");
          this.events.onError?.(new AgentError("socket_failed"));
        }
      };
      ws.addEventListener("error", dropped);
      ws.addEventListener("close", dropped);
      this.setState("listening");
    } catch (error) {
      if (stale()) {
        release(res);
        return;
      }
      release(res);
      this.current = null;
      this.setState("error");
      throw error instanceof AgentError ? error : new AgentError("mic_failed");
    }
  }

  /** Releases the microphone, closes the socket and the audio context. Safe to call at any time. */
  stop(): void {
    this.attempt++;
    this.abort?.abort();
    this.abort = null;
    const res = this.current;
    this.current = null;
    if (res) release(res);
    this.setState("idle");
  }

  /** The answer to a client tool call. `result` is a string (JSON text). */
  sendToolResult(toolCallId: string, result: string, isError: boolean): void {
    this.sendJson({ type: "client_tool_result", tool_call_id: toolCallId, result, is_error: isError });
  }

  /** Text the agent treats as if the user had said it. */
  sendUserMessage(text: string): void {
    this.sendJson({ type: "user_message", text });
  }

  /** Background context the agent reads without replying. */
  sendContextualUpdate(text: string): void {
    this.sendJson({ type: "contextual_update", text });
  }

  private sendJson(message: unknown): void {
    const res = this.current;
    const ws = res?.ws;
    if (!res?.ready || !ws || ws.readyState !== WS_OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch { /* socket closing */ }
  }

  private handleMessage(data: unknown): void {
    const m = parse(data);
    if (!m) return;
    const field = (name: string): Record<string, unknown> => {
      const value = m[name];
      return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    };

    switch (m.type) {
      case "audio": {
        const event = field("audio_event");
        const eventId = typeof event.event_id === "number" ? event.event_id : null;
        if (eventId !== null && eventId <= this.lastInterrupt) return;
        const samples = typeof event.audio_base_64 === "string" ? pcmFromBase64(event.audio_base_64) : null;
        if (samples) this.player.play(samples);
        return;
      }
      case "interruption": {
        const eventId = field("interruption_event").event_id;
        if (typeof eventId === "number") this.lastInterrupt = Math.max(this.lastInterrupt, eventId);
        this.player.interrupt();
        return;
      }
      case "ping": {
        const eventId = field("ping_event").event_id;
        if (typeof eventId === "number") this.sendJson({ type: "pong", event_id: eventId });
        return;
      }
      case "user_transcript": {
        const text = field("user_transcription_event").user_transcript;
        if (typeof text === "string" && text.trim()) this.events.onUserTranscript?.(text.trim());
        return;
      }
      case "agent_response": {
        const text = field("agent_response_event").agent_response;
        if (typeof text === "string" && text.trim()) this.events.onAgentResponse?.(text.trim());
        return;
      }
      case "vad_score": {
        const score = field("vad_score_event").vad_score;
        if (typeof score === "number") this.events.onVad?.(score);
        return;
      }
      case "client_tool_call": {
        const call = field("client_tool_call");
        if (typeof call.tool_call_id === "string" && typeof call.tool_name === "string") {
          const parameters = call.parameters && typeof call.parameters === "object" ? (call.parameters as Record<string, unknown>) : {};
          this.events.onToolCall?.({ id: call.tool_call_id, name: call.tool_name, parameters });
        }
        return;
      }
      default:
    }
  }
}

function parse(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") return null;
  try {
    const value: unknown = JSON.parse(data);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
