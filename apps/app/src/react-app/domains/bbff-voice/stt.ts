// Speech to text: the microphone is turned into 16 kHz mono 16-bit PCM and streamed
// to Deepgram over a WebSocket that is opened with a short-lived token from our own
// Edge Function. Port of the web app's useSTT, without its console logging.
//
// Privacy: nothing in this file logs or throws a transcript, a token or audio.
// Errors carry a short reason only.

import type { BbffVoiceApi } from "@/app/lib/bbff-voice-api";
import { createPcmFramer } from "./pcm";

export const STT_TARGET_RATE = 16000;
export const STT_SOCKET_URL = "wss://api.deepgram.com/v1/listen";
export const WORKLET_FILE = "pcm-worklet.js";
const SCRIPT_PROCESSOR_BLOCK = 2048;
/** The token lives 30 seconds; a start that took longer than this (permission prompt) fetches a new one. */
const TOKEN_MAX_AGE_MS = 20_000;
const CONNECT_TIMEOUT_MS = 10_000;
const WS_CONNECTING = 0;
const WS_OPEN = 1;

export type SttState = "idle" | "starting" | "listening" | "error";
export type SttPath = "worklet" | "script-processor";
export type SttFailureReason = "mic_denied" | "mic_missing" | "mic_failed" | "socket_failed" | "voice";

export class SttError extends Error {
  reason: SttFailureReason;
  /** The failed token call, when `reason` is "voice". */
  voiceError?: unknown;

  constructor(reason: SttFailureReason, voiceError?: unknown) {
    super(`Voice listening failed: ${reason}`);
    this.name = "SttError";
    this.reason = reason;
    this.voiceError = voiceError;
  }
}

export type SttEvents = {
  onState?: (state: SttState) => void;
  /** Words heard so far in the current utterance. Empty string clears it. */
  onInterim?: (text: string) => void;
  /** A finished utterance. */
  onUtterance?: (text: string) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: () => void;
  /** A failure after start() resolved (the socket dropped). start() itself rejects instead. */
  onError?: (error: SttError) => void;
};

export type SttOptions = {
  now?: () => number;
  connectTimeoutMs?: number;
};

/** Where the worklet file lives: next to index.html, whatever the page URL (file:// in the packaged app). */
export function workletUrl(): string {
  const base = typeof document !== "undefined" && document.baseURI ? document.baseURI : globalThis.location?.href;
  return new URL(WORKLET_FILE, base).href;
}

function audioContextConstructor(): typeof AudioContext | null {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function micFailure(error: unknown): SttError {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return new SttError("mic_denied");
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return new SttError("mic_missing");
  return new SttError("mic_failed");
}

type Resources = {
  stream?: MediaStream;
  ctx?: AudioContext;
  source?: MediaStreamAudioSourceNode;
  node?: AudioWorkletNode;
  processor?: ScriptProcessorNode;
  ws?: WebSocket;
};

function release(res: Resources): void {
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
    try { if (ws.readyState === WS_OPEN) ws.send(JSON.stringify({ type: "CloseStream" })); } catch { /* socket closing */ }
    try { ws.close(); } catch { /* socket closing */ }
  }
  const ctx = res.ctx;
  if (ctx && ctx.state !== "closed") {
    try {
      void Promise.resolve(ctx.close()).catch(() => undefined);
    } catch { /* already closed */ }
  }
}

export class BbffStt {
  private state: SttState = "idle";
  private attempt = 0;
  private current: Resources | null = null;
  private abort: AbortController | null = null;
  private lastPath: SttPath | null = null;
  private pendingFinal = "";
  private readonly now: () => number;
  private readonly connectTimeoutMs: number;

  constructor(
    private readonly api: Pick<BbffVoiceApi, "fetchSttToken">,
    private readonly events: SttEvents = {},
    options: SttOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  }

  get currentState(): SttState {
    return this.state;
  }

  /** Which capture path the last start used. */
  get path(): SttPath | null {
    return this.lastPath;
  }

  private setState(next: SttState): void {
    if (this.state === next) return;
    this.state = next;
    this.events.onState?.(next);
  }

  /**
   * Token first, then microphone, then audio graph, then socket. Resolves once the socket is open;
   * rejects with an SttError (everything it opened is released first). Resolves quietly when stop()
   * cancelled it. Call it from the click handler: the microphone prompt needs the user gesture.
   */
  async start(): Promise<void> {
    if (this.state === "starting" || this.state === "listening") return;
    const attempt = ++this.attempt;
    const stale = () => attempt !== this.attempt;
    const abort = new AbortController();
    this.abort = abort;
    const res: Resources = {};
    this.current = res;
    this.pendingFinal = "";
    this.setState("starting");

    try {
      // 1. Token.
      let token: string;
      let tokenAt: number;
      try {
        token = (await this.api.fetchSttToken(abort.signal)).token;
        tokenAt = this.now();
      } catch (error) {
        if (stale()) return;
        throw new SttError("voice", error);
      }
      if (stale()) return;

      // 2. Microphone.
      const mediaDevices = globalThis.navigator?.mediaDevices;
      if (!mediaDevices?.getUserMedia) throw new SttError("mic_failed");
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
      if (!Ctor) throw new SttError("mic_failed");
      try {
        res.ctx = new Ctor();
        if (res.ctx.state === "suspended") await res.ctx.resume();
      } catch {
        throw new SttError("mic_failed");
      }
      if (stale()) {
        release(res);
        return;
      }
      const ctx = res.ctx;
      const send = (frame: ArrayBuffer) => {
        const ws = res.ws;
        if (ws && ws.readyState === WS_OPEN) ws.send(frame);
      };
      // Whether Chromium loads a worklet module from file:// was never observed, so any failure here falls back.
      let node: AudioWorkletNode | null = null;
      try {
        if (typeof AudioWorkletNode === "undefined" || !ctx.audioWorklet) throw new Error("no worklet");
        await ctx.audioWorklet.addModule(workletUrl());
        node = new AudioWorkletNode(ctx, "pcm-worklet", {
          processorOptions: { targetRate: STT_TARGET_RATE },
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
          const framer = createPcmFramer(ctx.sampleRate, STT_TARGET_RATE);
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
        throw new SttError("mic_failed");
      }

      // 4. A token fetched long ago (slow permission prompt) is replaced before it is used.
      if (this.now() - tokenAt > TOKEN_MAX_AGE_MS) {
        try {
          token = (await this.api.fetchSttToken(abort.signal)).token;
        } catch (error) {
          if (stale()) {
            release(res);
            return;
          }
          throw new SttError("voice", error);
        }
        if (stale()) {
          release(res);
          return;
        }
      }

      // 5. Socket. The token goes in the sub-protocol pair because a browser cannot set headers on a WebSocket.
      const params = new URLSearchParams({
        model: "nova-3",
        smart_format: "true",
        interim_results: "true",
        endpointing: "300",
        utterance_end_ms: "1000",
        vad_events: "true",
        encoding: "linear16",
        sample_rate: String(STT_TARGET_RATE),
        channels: "1",
      });
      const SocketCtor = (globalThis as unknown as { WebSocket?: typeof WebSocket }).WebSocket;
      if (!SocketCtor) throw new SttError("socket_failed");
      let ws: WebSocket;
      try {
        ws = new SocketCtor(`${STT_SOCKET_URL}?${params.toString()}`, ["bearer", token]);
      } catch {
        throw new SttError("socket_failed");
      }
      ws.binaryType = "arraybuffer";
      res.ws = ws;

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new SttError("socket_failed")), this.connectTimeoutMs);
        const failBeforeOpen = () => {
          clearTimeout(timer);
          reject(new SttError("socket_failed"));
        };
        ws.addEventListener("open", () => {
          clearTimeout(timer);
          resolve();
        });
        ws.addEventListener("error", failBeforeOpen);
        ws.addEventListener("close", failBeforeOpen);
        abort.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (stale()) {
        release(res);
        return;
      }

      ws.addEventListener("message", (ev) => {
        if (!stale()) this.handleMessage(ev.data);
      });
      const dropped = () => {
        if (stale() || this.state !== "listening") return;
        this.attempt++;
        release(res);
        this.current = null;
        this.pendingFinal = "";
        this.setState("error");
        this.events.onError?.(new SttError("socket_failed"));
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
      throw error instanceof SttError ? error : new SttError("mic_failed");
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
    this.pendingFinal = "";
    this.setState("idle");
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const m = msg as {
      type?: string;
      speech_final?: boolean;
      is_final?: boolean;
      channel?: { alternatives?: { transcript?: string }[] };
    };

    if (m.type === "SpeechStarted") {
      this.events.onSpeechStart?.();
      return;
    }
    if (m.type === "UtteranceEnd") {
      this.events.onSpeechEnd?.();
      this.finishUtterance();
      return;
    }
    if (m.type === "Results") {
      const transcript = m.channel?.alternatives?.[0]?.transcript ?? "";
      if (!transcript) return;
      if (m.is_final) {
        this.pendingFinal = `${this.pendingFinal} ${transcript}`.trim();
        this.events.onInterim?.(this.pendingFinal);
        if (m.speech_final) {
          this.events.onSpeechEnd?.();
          this.finishUtterance();
        }
      } else {
        this.events.onInterim?.(`${this.pendingFinal} ${transcript}`.trim());
      }
    }
  }

  private finishUtterance(): void {
    const text = this.pendingFinal.trim();
    if (!text) return;
    this.pendingFinal = "";
    this.events.onInterim?.("");
    this.events.onUtterance?.(text);
  }
}
