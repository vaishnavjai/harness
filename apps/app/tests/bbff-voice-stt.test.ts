import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { createAccessTokenProvider } from "../src/app/lib/bbff-session";
import { BbffVoiceError, createBbffVoiceApi } from "../src/app/lib/bbff-voice-api";
import {
  BbffStt,
  SttError,
  STT_SOCKET_URL,
  workletUrl,
  type SttEvents,
  type SttOptions,
  type SttState,
} from "../src/react-app/domains/bbff-voice/stt";
import {
  CONFIG,
  FakeAudioContext,
  FakeAudioWorkletNode,
  FakeWebSocket,
  installVoiceFakes,
  json,
  mic,
  orderLog,
} from "./bbff-voice-fakes";

// The packaged app is a file:// page: the worklet URL must resolve next to index.html.
const PAGE = "file:///C:/Program%20Files/BBFF/resources/app/dist/index.html";
const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: PAGE });

let restoreFakes: () => void;
beforeEach(() => {
  restoreFakes = installVoiceFakes();
});
afterEach(() => restoreFakes());
afterAll(async () => {
  if (registeredDom) await GlobalRegistrator.unregister();
});

type Reply = Response | Error;

function setup(options?: { replies?: Reply[]; sttOptions?: SttOptions }) {
  const replies = options?.replies ?? [json({ token: "fake-grant-token-1", expiresAt: 1_800_000_030_000 })];
  const tokenRequests: Array<Record<string, string>> = [];
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    orderLog.push("token");
    tokenRequests.push({ ...(init?.headers as Record<string, string>) });
    const next = replies.shift() ?? json({ token: "fake-grant-token-extra", expiresAt: 1 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  // Real token provider and real voice API (and through it the real data client), fake fetch.
  const tokenProvider = createAccessTokenProvider({
    readSession: async () => ({ accessToken: "user-token", refreshToken: "refresh", expiresAt: 4_000_000_000 }),
    storeSession: async () => {},
    clearSession: async () => {},
    config: CONFIG,
  });
  const api = createBbffVoiceApi({ fetchImpl, tokenProvider, config: CONFIG });

  const log = {
    states: [] as SttState[],
    interim: [] as string[],
    utterances: [] as string[],
    speechStarts: 0,
    speechEnds: 0,
    errors: [] as SttError[],
  };
  const events: SttEvents = {
    onState: (s) => log.states.push(s),
    onInterim: (t) => log.interim.push(t),
    onUtterance: (t) => log.utterances.push(t),
    onSpeechStart: () => void log.speechStarts++,
    onSpeechEnd: () => void log.speechEnds++,
    onError: (e) => log.errors.push(e),
  };
  const stt = new BbffStt(api, events, options?.sttOptions);
  return { stt, log, tokenRequests };
}

/** Starts and opens the socket, as the speech service would. */
async function startListening(stt: BbffStt) {
  const started = stt.start();
  await waitFor(() => FakeWebSocket.instances.length === 1);
  FakeWebSocket.instances[0]!.open();
  await started;
  return FakeWebSocket.instances[0]!;
}

async function waitFor(condition: () => boolean, ms = 500) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function failure(promise: Promise<unknown>): Promise<SttError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SttError);
    return error as SttError;
  }
  throw new Error("expected start() to reject");
}

describe("stt start", () => {
  test("token first, then microphone, then audio graph, then socket", async () => {
    const { stt, tokenRequests } = setup();
    await startListening(stt);
    expect(orderLog).toEqual(["token", "mic", "context", "worklet", "socket"]);
    expect(tokenRequests[0]!.Authorization).toBe("Bearer user-token");
    expect(stt.currentState).toBe("listening");
  });

  test("the microphone is asked for mono with echo cancellation, noise suppression and auto gain", async () => {
    const { stt } = setup();
    await startListening(stt);
    expect(mic.calls).toEqual([
      { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
    ]);
  });

  test("the socket is Deepgram's listen endpoint with the source's parameters and the token as the bearer sub-protocol", async () => {
    const { stt } = setup();
    const ws = await startListening(stt);
    const url = new URL(ws.url);
    expect(`${url.origin}${url.pathname}`).toBe(STT_SOCKET_URL);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      model: "nova-3",
      smart_format: "true",
      interim_results: "true",
      endpointing: "300",
      utterance_end_ms: "1000",
      vad_events: "true",
      encoding: "linear16",
      sample_rate: "16000",
      channels: "1",
    });
    expect(ws.protocols).toEqual(["bearer", "fake-grant-token-1"]);
    expect(ws.binaryType).toBe("arraybuffer");
  });

  test("states go starting -> listening, and start() while listening does nothing", async () => {
    const { stt, log, tokenRequests } = setup();
    await startListening(stt);
    expect(log.states).toEqual(["starting", "listening"]);
    await stt.start();
    expect(tokenRequests).toHaveLength(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test("a token older than 20 seconds (slow permission prompt) is replaced before the socket opens", async () => {
    let clock = 1_000_000;
    mic.onRequest = () => {
      clock += 25_000;
    };
    const { stt, tokenRequests } = setup({
      replies: [
        json({ token: "stale-token", expiresAt: 1 }),
        json({ token: "fresh-token", expiresAt: 2 }),
      ],
      sttOptions: { now: () => clock },
    });
    const ws = await startListening(stt);
    expect(tokenRequests).toHaveLength(2);
    expect(ws.protocols).toEqual(["bearer", "fresh-token"]);
    expect(orderLog).toEqual(["token", "mic", "context", "worklet", "token", "socket"]);
  });

  test("a socket that never opens fails with socket_failed and releases everything", async () => {
    const { stt } = setup({ sttOptions: { connectTimeoutMs: 20 } });
    const error = await failure(stt.start());
    expect(error.reason).toBe("socket_failed");
    expect(stt.currentState).toBe("error");
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
    expect(FakeWebSocket.instances[0]!.readyState).toBe(3);
  });

  test("a socket that fails before it opens rejects with socket_failed", async () => {
    const { stt } = setup();
    const started = stt.start();
    await waitFor(() => FakeWebSocket.instances.length === 1);
    FakeWebSocket.instances[0]!.fail();
    expect((await failure(started)).reason).toBe("socket_failed");
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
  });
});

describe("stt capture path", () => {
  test("the worklet path: module loaded from the URL next to index.html, frames from the worklet go to the socket", async () => {
    const { stt } = setup();
    const ws = await startListening(stt);
    expect(stt.path).toBe("worklet");
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.modulesLoaded).toEqual(["file:///C:/Program%20Files/BBFF/resources/app/dist/pcm-worklet.js"]);
    expect(ctx.modulesLoaded[0]).toBe(workletUrl());
    expect(ctx.processors).toHaveLength(0);

    const node = FakeAudioWorkletNode.instances[0]!;
    expect(node.name).toBe("pcm-worklet");
    expect(node.options).toEqual({ processorOptions: { targetRate: 16000 }, numberOfInputs: 1, numberOfOutputs: 0 });
    expect(ctx.mediaSources[0]!.connectedTo).toBe(node);

    const frame = new Int16Array([1, -2, 3]).buffer;
    node.post(frame);
    expect(ws.frames).toEqual([frame]);
  });

  test("addModule failing (file:// not allowed, say) falls back to the ScriptProcessor and still streams the same frames", async () => {
    FakeAudioContext.worklet = "reject";
    const { stt } = setup();
    const ws = await startListening(stt);
    expect(stt.path).toBe("script-processor");
    const ctx = FakeAudioContext.instances[0]!;
    expect(FakeAudioWorkletNode.instances).toHaveLength(0);
    const processor = ctx.processors[0]!;
    expect(ctx.mediaSources[0]!.connectedTo).toBe(processor);
    expect(processor.connectedTo).toBe(ctx.destination);

    // 48 kHz known input -> 16 kHz 20 ms frames.
    const input = new Float32Array(2048);
    for (let i = 0; i < input.length; i++) input[i] = i / input.length - 0.5;
    processor.feed(input);
    processor.feed(input);
    expect(ws.frames.length).toBe(Math.floor((2 * 2048) / 3 / 320));
    expect(ws.frames.every((f) => f.byteLength === 640)).toBe(true);
    const first = new Int16Array(ws.frames[0]!);
    expect(first[0]).toBe(Math.trunc((2 / 2048 - 0.5) * 0x8000));
  });

  test("a context without audioWorklet, or no AudioWorkletNode class, also uses the ScriptProcessor", async () => {
    FakeAudioContext.worklet = "none";
    const first = setup();
    await startListening(first.stt);
    expect(first.stt.path).toBe("script-processor");
    first.stt.stop();

    FakeAudioContext.worklet = "ok";
    FakeWebSocket.instances = [];
    (globalThis as unknown as { AudioWorkletNode?: unknown }).AudioWorkletNode = undefined;
    const second = setup();
    await startListening(second.stt);
    expect(second.stt.path).toBe("script-processor");
  });

  test("frames produced before the socket is open are dropped, not buffered or thrown", async () => {
    const { stt } = setup();
    const started = stt.start();
    await waitFor(() => FakeWebSocket.instances.length === 1);
    FakeAudioWorkletNode.instances[0]!.post(new ArrayBuffer(640));
    FakeWebSocket.instances[0]!.open();
    await started;
    expect(FakeWebSocket.instances[0]!.frames).toHaveLength(0);
  });
});

describe("stt results", () => {
  test("interim text grows, speech_final sends one utterance, UtteranceEnd sends what is pending", async () => {
    const { stt, log } = setup();
    const ws = await startListening(stt);
    const result = (transcript: string, is_final: boolean, speech_final = false) => ({
      type: "Results",
      is_final,
      speech_final,
      channel: { alternatives: [{ transcript }] },
    });

    ws.receive({ type: "SpeechStarted" });
    ws.receive(result("hel", false));
    ws.receive(result("hello there", true));
    ws.receive(result("how are", false));
    ws.receive(result("how are you", true, true));
    expect(log.speechStarts).toBe(1);
    expect(log.interim).toEqual(["hel", "hello there", "hello there how are", "hello there how are you", ""]);
    expect(log.utterances).toEqual(["hello there how are you"]);
    expect(log.speechEnds).toBe(1);

    ws.receive(result("second part", true));
    expect(log.utterances).toHaveLength(1);
    ws.receive({ type: "UtteranceEnd" });
    expect(log.utterances).toEqual(["hello there how are you", "second part"]);

    // Nothing pending: UtteranceEnd says nothing more.
    ws.receive({ type: "UtteranceEnd" });
    expect(log.utterances).toHaveLength(2);
  });

  test("empty transcripts, bad JSON, binary and unknown messages are ignored", async () => {
    const { stt, log } = setup();
    const ws = await startListening(stt);
    ws.receive({ type: "Results", is_final: true, speech_final: true, channel: { alternatives: [{ transcript: "" }] } });
    ws.receive("{not json");
    ws.receive("null");
    ws.receive(new ArrayBuffer(8));
    ws.receive({ type: "Metadata" });
    expect(log.utterances).toEqual([]);
    expect(log.interim).toEqual([]);
  });

  test("messages after stop() are ignored", async () => {
    const { stt, log } = setup();
    const ws = await startListening(stt);
    stt.stop();
    ws.receive({ type: "Results", is_final: true, speech_final: true, channel: { alternatives: [{ transcript: "late words" }] } });
    expect(log.utterances).toEqual([]);
  });
});

describe("stt stop", () => {
  test("releases the microphone tracks, the audio nodes, the socket (CloseStream first) and the audio context", async () => {
    const { stt, log } = setup();
    const ws = await startListening(stt);
    const ctx = FakeAudioContext.instances[0]!;
    const node = FakeAudioWorkletNode.instances[0]!;
    stt.stop();

    expect(mic.tracks.length).toBe(1);
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(node.disconnected).toBe(true);
    expect(node.port.closed).toBe(true);
    expect(node.port.onmessage).toBeNull();
    expect(ctx.mediaSources[0]!.disconnected).toBe(true);
    expect(ws.texts).toEqual([JSON.stringify({ type: "CloseStream" })]);
    expect(ws.readyState).toBe(3);
    expect(ctx.closed).toBe(true);
    expect(stt.currentState).toBe("idle");
    expect(log.states.at(-1)).toBe("idle");
    expect(log.errors).toEqual([]);

    stt.stop(); // safe to repeat
  });

  test("the ScriptProcessor path is released too", async () => {
    FakeAudioContext.worklet = "reject";
    const { stt } = setup();
    await startListening(stt);
    const ctx = FakeAudioContext.instances[0]!;
    stt.stop();
    expect(ctx.processors[0]!.disconnected).toBe(true);
    expect(ctx.processors[0]!.onaudioprocess).toBeNull();
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(ctx.closed).toBe(true);
  });

  test("stop() while the token is being fetched cancels the start: no microphone, no socket", async () => {
    let release!: (r: Response) => void;
    const { stt } = setup({ replies: [new Promise<Response>((r) => (release = r)) as unknown as Response] });
    const started = stt.start();
    await waitFor(() => orderLog.includes("token"));
    stt.stop();
    release(json({ token: "fake-grant-token-1", expiresAt: 1 }));
    await started;
    expect(mic.calls).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(stt.currentState).toBe("idle");
  });

  test("stop() while the microphone prompt is open releases the stream when it arrives", async () => {
    const { stt } = setup();
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const original = mic.getUserMedia;
    mic.getUserMedia = async (c: unknown) => {
      await gate;
      return original.call(mic, c);
    };
    const started = stt.start();
    await waitFor(() => orderLog.includes("token"));
    stt.stop();
    finish();
    await started;
    mic.getUserMedia = original;
    expect(mic.tracks.length).toBe(1);
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  test("stop() while the socket is connecting closes it and releases everything", async () => {
    const { stt } = setup();
    const started = stt.start();
    await waitFor(() => FakeWebSocket.instances.length === 1);
    stt.stop();
    await started;
    expect(FakeWebSocket.instances[0]!.readyState).toBe(3);
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
    expect(stt.currentState).toBe("idle");
  });

  test("a start after stop() works again", async () => {
    const { stt } = setup({ replies: [json({ token: "t1", expiresAt: 1 }), json({ token: "t2", expiresAt: 2 })] });
    await startListening(stt);
    stt.stop();
    FakeWebSocket.instances = [];
    const ws = await startListening(stt);
    expect(ws.protocols).toEqual(["bearer", "t2"]);
    expect(stt.currentState).toBe("listening");
  });

  test("the socket dropping while listening reports socket_failed once and releases everything", async () => {
    const { stt, log } = setup();
    const ws = await startListening(stt);
    ws.serverClose(1011);
    expect(log.errors.map((e) => e.reason)).toEqual(["socket_failed"]);
    expect(stt.currentState).toBe("error");
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
  });
});

describe("stt failures", () => {
  const cases: Array<[string, string]> = [
    ["NotAllowedError", "mic_denied"],
    ["SecurityError", "mic_denied"],
    ["NotFoundError", "mic_missing"],
    ["NotReadableError", "mic_failed"],
    ["OverconstrainedError", "mic_failed"],
  ];
  for (const [name, reason] of cases) {
    test(`getUserMedia ${name} -> ${reason}; no socket or audio context is created`, async () => {
      mic.rejectWith = name;
      const { stt, log } = setup();
      const error = await failure(stt.start());
      expect(error.reason).toBe(reason as SttError["reason"]);
      expect(orderLog).toEqual(["token", "mic"]);
      expect(FakeWebSocket.instances).toHaveLength(0);
      expect(FakeAudioContext.instances).toHaveLength(0);
      expect(stt.currentState).toBe("error");
      expect(log.states).toEqual(["starting", "error"]);
    });
  }

  test("no microphone API at all -> mic_failed", async () => {
    Object.defineProperty(globalThis.navigator, "mediaDevices", { configurable: true, value: undefined });
    const { stt } = setup();
    expect((await failure(stt.start())).reason).toBe("mic_failed");
  });

  test("a voice-not-set-up answer from the token function is surfaced and the microphone is never touched", async () => {
    const { stt } = setup({ replies: [json({ error: "voice_not_configured", message: "Voice not configured" }, 503)] });
    const error = await failure(stt.start());
    expect(error.reason).toBe("voice");
    expect(error.voiceError).toBeInstanceOf(BbffVoiceError);
    expect((error.voiceError as BbffVoiceError).reason).toBe("not_configured");
    expect(mic.calls).toHaveLength(0);
    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(stt.currentState).toBe("error");
  });

  test("a rate-limited token request carries retryAfterSeconds", async () => {
    const { stt } = setup({ replies: [json({ error: "rate_limited", message: "x" }, 429, { "Retry-After": "12" })] });
    const error = await failure(stt.start());
    expect((error.voiceError as BbffVoiceError).reason).toBe("rate_limited");
    expect((error.voiceError as BbffVoiceError).retryAfterSeconds).toBe(12);
  });

  test("a failed start can be tried again", async () => {
    mic.rejectWith = "NotAllowedError";
    const { stt } = setup({ replies: [json({ token: "t1", expiresAt: 1 }), json({ token: "t2", expiresAt: 2 })] });
    await failure(stt.start());
    mic.rejectWith = null;
    const ws = await startListening(stt);
    expect(ws.protocols).toEqual(["bearer", "t2"]);
  });

  test("an error raised after words were heard carries only the reason, never the transcript or the token", async () => {
    const { stt, log } = setup();
    const ws = await startListening(stt);
    ws.receive({ type: "Results", is_final: false, channel: { alternatives: [{ transcript: "private-words-5521" }] } });
    ws.serverClose();
    expect(log.errors).toHaveLength(1);
    expect(log.errors[0]!.message).toBe("Voice listening failed: socket_failed");
    expect(JSON.stringify(log.errors[0])).not.toContain("private-words-5521");
    expect(JSON.stringify(log.errors[0])).not.toContain("fake-grant-token");
  });
});
