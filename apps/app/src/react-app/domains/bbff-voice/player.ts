// The agent's voice: 16 kHz 16-bit PCM chunks are played back to back through Web Audio.
// One audio context and an analyser (for the overlay's visualizer) live here.
//
// Privacy: nothing in this file logs.

/** The agent speaks exactly this format (the agent is set to pcm_16000). */
export const PLAYER_RATE = 16000;

export type PlayerEvents = {
  onPlaying?: (playing: boolean) => void;
};

function audioContextConstructor(): typeof AudioContext | null {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

export class BbffPlayer {
  private ctx: AudioContext | null = null;
  private analyserNode: AnalyserNode | null = null;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private playing = false;

  constructor(private readonly events: PlayerEvents = {}) {}

  get analyser(): AnalyserNode | null {
    return this.analyserNode;
  }

  get isPlaying(): boolean {
    return this.playing;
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

  /** Queues one chunk right after what is already queued. */
  play(samples: Int16Array): void {
    const ctx = this.ctx;
    if (!ctx || !this.analyserNode || samples.length === 0) return;
    const buffer = ctx.createBuffer(1, samples.length, PLAYER_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i]! / 0x8000;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyserNode);
    const start = Math.max(ctx.currentTime, this.nextStart);
    source.start(start);
    this.nextStart = start + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      try { source.disconnect(); } catch { /* already disconnected */ }
      this.updatePlaying();
    };
    this.updatePlaying();
  }

  /** Stops the sound at once and drops everything queued. */
  interrupt(): void {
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

  private updatePlaying(): void {
    const next = this.sources.size > 0;
    if (next === this.playing) return;
    this.playing = next;
    this.events.onPlaying?.(next);
  }
}
