// Fakes for the voice tests: WebSocket, microphone, Web Audio. Not a test file.
// They record what the code under test does and let a test play the other side
// (the speech service answering, the microphone being denied, a sound ending).

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Optional shared list the fakes append to, so a test can assert the order of steps across fakes. */
export const orderLog: string[] = [];

type Listener = (event: any) => void;

export class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  private listeners = new Map<string, Listener[]>();

  constructor(
    public url: string,
    public protocols?: string | string[],
  ) {
    orderLog.push("socket");
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  private emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== 1) throw new Error("socket is not open");
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", { code: 1000, reason: "", wasClean: true });
  }

  // ---- the service's side ----
  open(): void {
    this.readyState = 1;
    this.emit("open");
  }
  receive(message: unknown): void {
    this.emit("message", { data: typeof message === "string" || message instanceof ArrayBuffer ? message : JSON.stringify(message) });
  }
  serverClose(code = 1011): void {
    this.readyState = 3;
    this.emit("close", { code, reason: "", wasClean: false });
  }
  fail(): void {
    this.emit("error");
    this.readyState = 3;
    this.emit("close", { code: 1006, reason: "", wasClean: false });
  }

  get frames(): ArrayBuffer[] {
    return this.sent.filter((item): item is ArrayBuffer => typeof item !== "string");
  }
  get texts(): string[] {
    return this.sent.filter((item): item is string => typeof item === "string");
  }
}

export class FakeTrack {
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

export const mic = {
  calls: [] as unknown[],
  tracks: [] as FakeTrack[],
  /** When set, the next getUserMedia rejects with an error of this name. */
  rejectWith: null as string | null,
  /** Runs inside getUserMedia (a test can move a fake clock there, to simulate a slow permission prompt). */
  onRequest: null as (() => void) | null,
  reset(): void {
    this.calls = [];
    this.tracks = [];
    this.rejectWith = null;
    this.onRequest = null;
  },
  async getUserMedia(constraints: unknown): Promise<unknown> {
    orderLog.push("mic");
    mic.calls.push(constraints);
    mic.onRequest?.();
    if (mic.rejectWith) {
      const error = new Error("mic failure");
      error.name = mic.rejectWith;
      throw error;
    }
    const track = new FakeTrack();
    mic.tracks.push(track);
    return { getTracks: () => [track] };
  },
};

class FakeNode {
  connectedTo: unknown = null;
  disconnected = false;
  connect(target: unknown): void {
    this.connectedTo = target;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

export class FakeScriptProcessor extends FakeNode {
  onaudioprocess: ((event: any) => void) | null = null;
  feed(samples: Float32Array): void {
    this.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
  }
}

export class FakeAudioWorkletNode extends FakeNode {
  static instances: FakeAudioWorkletNode[] = [];
  port = {
    onmessage: null as ((event: { data: ArrayBuffer }) => void) | null,
    closed: false,
    close() {
      this.closed = true;
    },
  };
  constructor(
    public context: unknown,
    public name: string,
    public options: any,
  ) {
    super();
    FakeAudioWorkletNode.instances.push(this);
  }
  /** The worklet posting one frame. */
  post(frame: ArrayBuffer): void {
    this.port.onmessage?.({ data: frame });
  }
}

export class FakeBufferSource extends FakeNode {
  buffer: any = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stopped = false;
  start(when: number): void {
    this.startedAt = when;
  }
  stop(): void {
    this.stopped = true;
  }
  /** The sound finished playing. */
  end(): void {
    this.onended?.();
  }
}

export class FakeAnalyser extends FakeNode {
  fftSize = 2048;
  smoothingTimeConstant = 0;
  frequencyBinCount = 128;
  getByteFrequencyData(): void {}
}

export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  /** "ok": addModule resolves. "reject": it rejects. "none": the context has no audioWorklet at all. */
  static worklet: "ok" | "reject" | "none" = "ok";
  /** Next decodeAudioData rejects. */
  static decodeFails = false;
  state = "running";
  sampleRate = 48000;
  currentTime = 0;
  destination = { kind: "destination" };
  closed = false;
  resumeCalls = 0;
  modulesLoaded: string[] = [];
  processors: FakeScriptProcessor[] = [];
  bufferSources: FakeBufferSource[] = [];
  analysers: FakeAnalyser[] = [];
  mediaSources: FakeNode[] = [];
  audioWorklet?: { addModule(url: string): Promise<void> };

  constructor() {
    orderLog.push("context");
    FakeAudioContext.instances.push(this);
    if (FakeAudioContext.worklet !== "none") {
      this.audioWorklet = {
        addModule: async (url: string) => {
          orderLog.push("worklet");
          this.modulesLoaded.push(url);
          if (FakeAudioContext.worklet === "reject") throw new Error("could not load module");
        },
      };
    }
  }

  async resume(): Promise<void> {
    this.resumeCalls++;
    this.state = "running";
  }
  async close(): Promise<void> {
    this.closed = true;
    this.state = "closed";
  }
  createMediaStreamSource(): FakeNode {
    const node = new FakeNode();
    this.mediaSources.push(node);
    return node;
  }
  createScriptProcessor(): FakeScriptProcessor {
    const processor = new FakeScriptProcessor();
    this.processors.push(processor);
    return processor;
  }
  createAnalyser(): FakeAnalyser {
    const analyser = new FakeAnalyser();
    this.analysers.push(analyser);
    return analyser;
  }
  createBufferSource(): FakeBufferSource {
    const source = new FakeBufferSource();
    this.bufferSources.push(source);
    return source;
  }
  /** The first byte of the audio identifies the chunk; every decoded sound lasts two seconds. */
  async decodeAudioData(data: ArrayBuffer): Promise<{ id: number; duration: number }> {
    if (FakeAudioContext.decodeFails) throw new Error("cannot decode");
    return { id: new Uint8Array(data)[0] ?? -1, duration: 2 };
  }
}

/** Puts the fakes on globalThis and returns a function that puts the originals back. */
export function installVoiceFakes(): () => void {
  const g = globalThis as any;
  const saved = {
    WebSocket: g.WebSocket,
    AudioContext: g.AudioContext,
    AudioWorkletNode: g.AudioWorkletNode,
    mediaDevices: Object.getOwnPropertyDescriptor(g.navigator, "mediaDevices"),
  };
  FakeWebSocket.instances = [];
  FakeAudioWorkletNode.instances = [];
  FakeAudioContext.instances = [];
  FakeAudioContext.worklet = "ok";
  FakeAudioContext.decodeFails = false;
  orderLog.length = 0;
  mic.reset();
  g.WebSocket = FakeWebSocket;
  g.AudioContext = FakeAudioContext;
  g.AudioWorkletNode = FakeAudioWorkletNode;
  Object.defineProperty(g.navigator, "mediaDevices", { configurable: true, value: mic });
  return () => {
    g.WebSocket = saved.WebSocket;
    g.AudioContext = saved.AudioContext;
    g.AudioWorkletNode = saved.AudioWorkletNode;
    if (saved.mediaDevices) Object.defineProperty(g.navigator, "mediaDevices", saved.mediaDevices);
    else delete g.navigator.mediaDevices;
  };
}

export function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** A 200 audio answer whose first byte is `id`. */
export function wav(id: number): Response {
  return new Response(new Uint8Array([id, 1, 2, 3]), { status: 200, headers: { "Content-Type": "audio/wav" } });
}

export const BASE = "https://fake-project.supabase.test";
export const CONFIG = { supabaseUrl: BASE, supabaseAnonKey: "fake-anon-key" };
