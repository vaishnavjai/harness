// Text to speech: streamed reply text is cut into sentence-sized chunks, each chunk
// is turned into audio by our Edge Function (at most two requests at a time), and the
// audio is played back to back through Web Audio. Port of the web app's useTTS.
//
// Privacy: nothing in this file logs, and no error carries the text that was spoken.

import { BbffDataError } from "@/app/lib/bbff-data";
import { BbffVoiceError, TTS_MAX_CHARACTERS, type BbffVoiceApi } from "@/app/lib/bbff-voice-api";

const MAX_IN_FLIGHT = 2;
/** A buffer this long with no sentence end is cut at the next space, so a long sentence starts speaking early. */
const SOFT_LIMIT = 80;

// ---- cutting the stream into chunks ----

// A sentence ends at . ! ? (plus closing quotes or brackets) followed by white space; a line break also ends a chunk.
const BOUNDARY = /([.!?…]+["'”’)\]]*)\s|\n/g;
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs"]);

/** "Dr", "e.g", "U.S", a lone initial, or a list number at the start of a line, before a period: not the end of a sentence. */
function endsWithAbbreviation(before: string): boolean {
  if (/(^|\n)\s*\d+$/.test(before)) return true;
  const word = (before.match(/(\S+)$/)?.[1] ?? "").replace(/^[^\p{L}\p{N}]+/u, "");
  if (word === "") return false;
  return ABBREVIATIONS.has(word.toLowerCase()) || /^(\p{L}\.)+\p{L}$/u.test(word) || /^\p{L}$/u.test(word);
}

/** Index just after the first real sentence or line end in `buf`, or -1. */
function nextBoundary(buf: string): number {
  BOUNDARY.lastIndex = 0;
  for (let m = BOUNDARY.exec(buf); m; m = BOUNDARY.exec(buf)) {
    if (m[1] === undefined) return m.index; // a line break
    if (!endsWithAbbreviation(buf.slice(0, m.index))) return m.index + m[1].length;
  }
  return -1;
}

/** Plain-text version of a chunk for the speech service: emphasis marks, headings, bullets and link targets removed. */
export function speakable(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*~]+/g, "")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-+•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Splits at white space so every piece is at most `max` characters (a word longer than that is cut). */
function splitLong(text: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    if (cut <= 0) cut = max;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  pieces.push(rest);
  return pieces;
}

function toChunks(raw: string, max: number): string[] {
  const spoken = speakable(raw);
  // Needs a letter or a digit: "...", "---" and "**" are not worth a request.
  if (!/[\p{L}\p{N}]/u.test(spoken)) return [];
  return splitLong(spoken, max).filter((piece) => /[\p{L}\p{N}]/u.test(piece));
}

export function createSentenceChunker(max = TTS_MAX_CHARACTERS) {
  let buffer = "";

  function drain(final: boolean): string[] {
    const chunks: string[] = [];
    for (;;) {
      let cut = nextBoundary(buffer);
      if (cut < 0 && buffer.length >= SOFT_LIMIT) {
        const space = buffer.indexOf(" ", SOFT_LIMIT);
        if (space > 0) cut = space;
        else if (buffer.length >= max) cut = max;
      }
      if (cut < 0) break;
      chunks.push(...toChunks(buffer.slice(0, cut), max));
      buffer = buffer.slice(cut).trimStart();
    }
    if (final) {
      chunks.push(...toChunks(buffer, max));
      buffer = "";
    }
    return chunks;
  }

  return {
    /** Adds streamed text; returns the chunks that are complete now. */
    push(delta: string): string[] {
      if (!delta) return [];
      buffer += delta;
      return drain(false);
    },
    /** The reply is over: whatever is left becomes the last chunk(s). */
    flush(): string[] {
      return drain(true);
    },
    clear(): void {
      buffer = "";
    },
  };
}

// ---- playback ----

type Slot = { text: string; audio?: AudioBuffer; done: boolean; skipped: boolean; controller?: AbortController };

export type TtsEvents = {
  onPlaying?: (playing: boolean) => void;
  /** Speaking of the current reply stopped because of this error (limit, not set up, network...). */
  onError?: (error: unknown) => void;
};

function audioContextConstructor(): typeof AudioContext | null {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

export class BbffTts {
  private ctx: AudioContext | null = null;
  private analyserNode: AnalyserNode | null = null;
  private readonly chunker = createSentenceChunker();
  private slots: Slot[] = [];
  private nextFetch = 0;
  private nextPlay = 0;
  private inFlight = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  /** Bumped by interrupt(): answers that arrive for an older generation are dropped. */
  private generation = 0;
  private enabled = true;
  /** This reply is not spoken any more (interrupted, or a request failed). */
  private replyStopped = false;
  /** Not set up / daily limit: nothing is requested again until reset(). */
  private blockedForSession = false;
  private playing = false;

  constructor(
    private readonly api: Pick<BbffVoiceApi, "synthesizeSpeech">,
    private readonly events: TtsEvents = {},
  ) {}

  get analyser(): AnalyserNode | null {
    return this.analyserNode;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get isBlocked(): boolean {
    return this.blockedForSession;
  }

  /** A persona with voice turned off is never spoken. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.interrupt();
  }

  /** A new voice session: forget a "not set up" or "daily limit" stop from the last one. */
  reset(): void {
    this.blockedForSession = false;
  }

  /** Creates (or resumes) the audio context. Call it first thing in the click handler. */
  async ensureContext(): Promise<AudioContext> {
    if (!this.ctx || this.ctx.state === "closed") {
      const Ctor = audioContextConstructor();
      if (!Ctor) throw new Error("Web Audio is not available");
      const ctx = new Ctor();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.8;
      analyser.connect(ctx.destination);
      this.ctx = ctx;
      this.analyserNode = analyser;
      this.nextStart = 0;
    }
    if (this.ctx.state === "suspended") await this.ctx.resume();
    return this.ctx;
  }

  /** A new reply starts: it may be spoken again after an earlier interrupt or failure. */
  beginReply(): void {
    this.replyStopped = false;
    this.chunker.clear();
  }

  pushText(delta: string): void {
    if (!this.canAccept()) return;
    this.enqueue(this.chunker.push(delta));
  }

  /** The reply is complete: speak what is left. */
  flush(): void {
    if (!this.canAccept()) return;
    this.enqueue(this.chunker.flush());
  }

  /** Stops playback at once, drops queued chunks, aborts requests, and ignores the rest of this reply. */
  interrupt(): void {
    this.generation++;
    this.replyStopped = true;
    this.chunker.clear();
    for (const slot of this.slots) slot.controller?.abort();
    this.slots = [];
    this.nextFetch = 0;
    this.nextPlay = 0;
    this.inFlight = 0;
    for (const source of this.sources) {
      try { source.onended = null; } catch { /* already gone */ }
      try { source.stop(); } catch { /* not started */ }
      try { source.disconnect(); } catch { /* already disconnected */ }
    }
    this.sources.clear();
    if (this.ctx) this.nextStart = this.ctx.currentTime;
    this.updatePlaying();
  }

  /** Interrupts and releases the audio context. */
  dispose(): void {
    this.interrupt();
    const ctx = this.ctx;
    this.ctx = null;
    this.analyserNode = null;
    if (ctx && ctx.state !== "closed") {
      try {
        void Promise.resolve(ctx.close()).catch(() => undefined);
      } catch { /* already closed */ }
    }
  }

  private canAccept(): boolean {
    return this.enabled && !this.replyStopped && !this.blockedForSession && this.ctx !== null;
  }

  private enqueue(chunks: string[]): void {
    for (const text of chunks) this.slots.push({ text, done: false, skipped: false });
    this.pump();
    this.updatePlaying();
  }

  private pump(): void {
    while (this.inFlight < MAX_IN_FLIGHT && this.nextFetch < this.slots.length) {
      const slot = this.slots[this.nextFetch++]!;
      if (slot.skipped) continue;
      this.inFlight++;
      void this.fetchSlot(slot, this.generation);
    }
  }

  private async fetchSlot(slot: Slot, generation: number): Promise<void> {
    const controller = new AbortController();
    slot.controller = controller;
    try {
      const bytes = await this.api.synthesizeSpeech(slot.text, controller.signal);
      if (generation !== this.generation) return;
      const ctx = this.ctx;
      if (!ctx) throw new BbffVoiceError("server", undefined, "unavailable");
      const audio = await ctx.decodeAudioData(bytes.slice(0));
      if (generation !== this.generation) return;
      slot.audio = audio;
    } catch (error) {
      if (generation !== this.generation || controller.signal.aborted) return;
      this.fail(slot, error);
    } finally {
      if (generation === this.generation) {
        this.inFlight--;
        slot.done = true;
        slot.controller = undefined;
        this.drain();
        this.pump();
        this.updatePlaying();
      }
    }
  }

  /** One request failed: this reply is not spoken any further, earlier chunks still play out. */
  private fail(failed: Slot, error: unknown): void {
    const reasonIsPermanent =
      error instanceof BbffVoiceError && (error.reason === "not_configured" || error.reason === "daily_limit");
    if (reasonIsPermanent) this.blockedForSession = true;
    const alreadyStopped = this.replyStopped;
    this.replyStopped = true;
    this.chunker.clear();
    const index = this.slots.indexOf(failed);
    this.slots.forEach((slot, i) => {
      if (i > index && !slot.done) {
        slot.skipped = true;
        slot.controller?.abort();
        if (i >= this.nextFetch) slot.done = true;
      }
    });
    if (!alreadyStopped) {
      this.events.onError?.(error instanceof BbffDataError ? error : new BbffVoiceError("server", undefined, "unavailable"));
    }
  }

  /** Schedules finished chunks in order, stopping at the first one still being fetched. */
  private drain(): void {
    const ctx = this.ctx;
    while (this.nextPlay < this.slots.length && this.slots[this.nextPlay]!.done) {
      const slot = this.slots[this.nextPlay++]!;
      if (!slot.audio || slot.skipped || !ctx || !this.analyserNode) continue;
      const source = ctx.createBufferSource();
      source.buffer = slot.audio;
      source.connect(this.analyserNode);
      const start = Math.max(ctx.currentTime, this.nextStart);
      source.start(start);
      this.nextStart = start + slot.audio.duration;
      this.sources.add(source);
      source.onended = () => {
        this.sources.delete(source);
        try { source.disconnect(); } catch { /* already disconnected */ }
        this.updatePlaying();
      };
    }
  }

  private updatePlaying(): void {
    const pendingChunks = this.slots.some((slot, i) => i >= this.nextPlay && !slot.skipped);
    const next = pendingChunks || this.sources.size > 0;
    if (next === this.playing) return;
    this.playing = next;
    this.events.onPlaying?.(next);
  }
}
