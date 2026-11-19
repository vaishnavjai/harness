import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { createAccessTokenProvider } from "../src/app/lib/bbff-session";
import { BbffVoiceError, createBbffVoiceApi } from "../src/app/lib/bbff-voice-api";
import {
  AgentError,
  BbffAgent,
  workletUrl,
  type AgentEvents,
  type AgentOptions,
  type AgentState,
  type AgentToolCall,
} from "../src/react-app/domains/bbff-voice/agent";
import { BbffPlayer } from "../src/react-app/domains/bbff-voice/player";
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

const SIGNED_URL = "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent-test&conversation_signature=sig-1";
const VARIABLES = { mode: "chat", persona_name: "", persona_instructions: "", first_line: "Hi." };
const METADATA = {
  type: "conversation_initiation_metadata",
  conversation_initiation_metadata_event: {
    conversation_id: "c1",
    agent_output_audio_format: "pcm_16000",
    user_input_audio_format: "pcm_16000",
  },
};
const sessionReply = (url = SIGNED_URL) => json({ signedUrl: url, expiresAt: 1_800_000_060_000 });

type Reply = Response | Error;

function setup(options?: { replies?: Reply[]; agentOptions?: AgentOptions }) {
  const replies = options?.replies ?? [sessionReply()];
  const sessionRequests: Array<Record<string, string>> = [];
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    orderLog.push("session");
    sessionRequests.push({ ...(init?.headers as Record<string, string>) });
    const next = replies.shift() ?? sessionReply("wss://api.elevenlabs.io/v1/convai/conversation?extra=1");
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
    states: [] as AgentState[],
    transcripts: [] as string[],
    responses: [] as string[],
    vad: [] as number[],
    tools: [] as AgentToolCall[],
    ended: 0,
    errors: [] as AgentError[],
  };
  const events: AgentEvents = {
    onState: (s) => log.states.push(s),
    onUserTranscript: (t) => log.transcripts.push(t),
    onAgentResponse: (t) => log.responses.push(t),
    onVad: (v) => log.vad.push(v),
    onToolCall: (c) => log.tools.push(c),
    onEnded: () => void log.ended++,
    onError: (e) => log.errors.push(e),
  };
  const playing: boolean[] = [];
  const player = new BbffPlayer({ onPlaying: (p) => playing.push(p) });
  const agent = new BbffAgent(api, player, events, options?.agentOptions);
  return { agent, player, log, playing, sessionRequests };
}

/** Starts, opens the socket and answers the metadata, as the agent service would. */
async function startListening(agent: BbffAgent) {
  const started = agent.start({ dynamicVariables: VARIABLES });
  await waitFor(() => FakeWebSocket.instances.length === 1);
  const ws = FakeWebSocket.instances[0]!;
  ws.open();
  ws.receive(METADATA);
  await started;
  return ws;
}

async function waitFor(condition: () => boolean, ms = 500) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function failure(promise: Promise<unknown>): Promise<AgentError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AgentError);
    return error as AgentError;
  }
  throw new Error("expected start() to reject");
}

const base64 = (samples: number[]) => {
  const bytes = new Uint8Array(new Int16Array(samples).buffer);
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const messages = (ws: FakeWebSocket) => ws.texts.map((text) => JSON.parse(text) as Record<string, unknown>);

describe("agent start", () => {
  test("signed URL first, then microphone, then audio graph, then socket", async () => {
    const { agent, sessionRequests } = setup();
    await startListening(agent);
    expect(orderLog).toEqual(["session", "mic", "context", "worklet", "socket"]);
    expect(sessionRequests[0]!.Authorization).toBe("Bearer user-token");
    expect(agent.currentState).toBe("listening");
  });

  test("the microphone is asked for mono with echo cancellation, noise suppression and auto gain", async () => {
    const { agent } = setup();
    await startListening(agent);
    expect(mic.calls).toEqual([
      { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } },
    ]);
  });

  test("the socket opens the signed URL exactly, with no sub-protocol", async () => {
    const { agent } = setup();
    const ws = await startListening(agent);
    expect(ws.url).toBe(SIGNED_URL);
    expect(ws.protocols).toBeUndefined();
  });

  test("states go starting -> listening, and start() while listening does nothing", async () => {
    const { agent, log, sessionRequests } = setup();
    await startListening(agent);
    expect(log.states).toEqual(["starting", "listening"]);
    await agent.start({ dynamicVariables: VARIABLES });
    expect(sessionRequests).toHaveLength(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  test("a signed URL older than 20 seconds (slow permission prompt) is replaced before the socket opens", async () => {
    let clock = 1_000_000;
    mic.onRequest = () => {
      clock += 25_000;
    };
    const fresh = "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent-test&conversation_signature=fresh";
    const { agent, sessionRequests } = setup({
      replies: [sessionReply("wss://api.elevenlabs.io/v1/convai/conversation?conversation_signature=stale"), sessionReply(fresh)],
      agentOptions: { now: () => clock },
    });
    const ws = await startListening(agent);
    expect(sessionRequests).toHaveLength(2);
    expect(ws.url).toBe(fresh);
    expect(orderLog).toEqual(["session", "mic", "context", "worklet", "session", "socket"]);
  });

  test("a socket that never opens fails with socket_failed and releases everything", async () => {
    const { agent } = setup({ agentOptions: { connectTimeoutMs: 20 } });
    const error = await failure(agent.start({ dynamicVariables: VARIABLES }));
    expect(error.reason).toBe("socket_failed");
    expect(agent.currentState).toBe("error");
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
    expect(FakeWebSocket.instances[0]!.readyState).toBe(3);
  });

  test("a socket that fails before it opens rejects with socket_failed", async () => {
    const { agent } = setup();
    const started = agent.start({ dynamicVariables: VARIABLES });
    await waitFor(() => FakeWebSocket.instances.length === 1);
    FakeWebSocket.instances[0]!.fail();
    expect((await failure(started)).reason).toBe("socket_failed");
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
  });
});

describe("agent capture path", () => {
  test("the worklet path: module loaded from the URL next to index.html, frames from the worklet go to the socket", async () => {
    const { agent } = setup();
    const ws = await startListening(agent);
    expect(agent.path).toBe("worklet");
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.modulesLoaded).toEqual(["file:///C:/Program%20Files/BBFF/resources/app/dist/pcm-worklet.js"]);
    expect(ctx.modulesLoaded[0]).toBe(workletUrl());
    expect(ctx.processors).toHaveLength(0);

    const node = FakeAudioWorkletNode.instances[0]!;
    expect(node.name).toBe("pcm-worklet");
    expect(node.options).toEqual({ processorOptions: { targetRate: 16000 }, numberOfInputs: 1, numberOfOutputs: 0 });
    expect(ctx.mediaSources[0]!.connectedTo).toBe(node);

    node.post(new Int16Array([1, -2, 3]).buffer);
    expect(messages(ws).at(-1)).toEqual({ user_audio_chunk: base64([1, -2, 3]) });
  });

  test("addModule failing (file:// not allowed, say) falls back to the ScriptProcessor and still streams the same frames", async () => {
    FakeAudioContext.worklet = "reject";
    const { agent } = setup();
    const ws = await startListening(agent);
    expect(agent.path).toBe("script-processor");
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
    const chunks = messages(ws).filter((m) => "user_audio_chunk" in m);
    expect(chunks.length).toBe(Math.floor((2 * 2048) / 3 / 320));
    const bytes = atob(String(chunks[0]!.user_audio_chunk));
    expect(bytes.length).toBe(640);
    const first = new Int16Array(Uint8Array.from(bytes, (c) => c.charCodeAt(0)).buffer);
    expect(first[0]).toBe(Math.trunc((2 / 2048 - 0.5) * 0x8000));
  });

  test("a context without audioWorklet, or no AudioWorkletNode class, also uses the ScriptProcessor", async () => {
    FakeAudioContext.worklet = "none";
    const first = setup();
    await startListening(first.agent);
    expect(first.agent.path).toBe("script-processor");
    first.agent.stop();

    FakeAudioContext.worklet = "ok";
    FakeWebSocket.instances = [];
    (globalThis as unknown as { AudioWorkletNode?: unknown }).AudioWorkletNode = undefined;
    const second = setup();
    await startListening(second.agent);
    expect(second.agent.path).toBe("script-processor");
  });

  test("frames produced before the agent is ready are dropped, not buffered or thrown", async () => {
    const { agent } = setup();
    const started = agent.start({ dynamicVariables: VARIABLES });
    await waitFor(() => FakeWebSocket.instances.length === 1);
    FakeAudioWorkletNode.instances[0]!.post(new ArrayBuffer(640));
    const ws = FakeWebSocket.instances[0]!;
    ws.open();
    FakeAudioWorkletNode.instances[0]!.post(new ArrayBuffer(640));
    ws.receive(METADATA);
    await started;
    expect(ws.texts.filter((text) => text.includes("user_audio_chunk"))).toHaveLength(0);
  });
});

describe("agent messages", () => {
  test("user_transcript, agent_response and vad_score reach their callbacks", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    ws.receive({ type: "vad_score", vad_score_event: { vad_score: 0.9 } });
    ws.receive({ type: "user_transcript", user_transcription_event: { user_transcript: "hello there" } });
    ws.receive({ type: "agent_response", agent_response_event: { agent_response: "Hi, how can I help?" } });
    ws.receive({ type: "agent_response_correction", agent_response_correction_event: { corrected_agent_response: "x" } });
    expect(log.vad).toEqual([0.9]);
    expect(log.transcripts).toEqual(["hello there"]);
    expect(log.responses).toEqual(["Hi, how can I help?"]);
  });

  test("empty transcripts, bad JSON, binary and unknown messages are ignored", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    ws.receive({ type: "user_transcript", user_transcription_event: { user_transcript: "" } });
    ws.receive("{not json");
    ws.receive("null");
    ws.receive(new ArrayBuffer(8));
    ws.receive({ type: "internal_tentative_agent_response" });
    expect(log.transcripts).toEqual([]);
    expect(log.responses).toEqual([]);
    expect(log.errors).toEqual([]);
  });

  test("messages after stop() are ignored", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    agent.stop();
    ws.receive({ type: "user_transcript", user_transcription_event: { user_transcript: "late words" } });
    expect(log.transcripts).toEqual([]);
  });

  test("frames go out as user_audio_chunk JSON with base64 16 kHz PCM, never as binary", async () => {
    const { agent } = setup();
    const ws = await startListening(agent);
    const frame = new Int16Array([100, -200, 300, -400]).buffer;
    FakeAudioWorkletNode.instances[0]!.post(frame);
    expect(ws.frames).toHaveLength(0);
    const last = messages(ws).at(-1)!;
    expect(Object.keys(last)).toEqual(["user_audio_chunk"]);
    expect(last.user_audio_chunk).toBe(base64([100, -200, 300, -400]));
  });

  test("without a voice override the first message has no conversation_config_override key", async () => {
    const { agent } = setup();
    void agent.start({ dynamicVariables: VARIABLES }).catch(() => undefined);
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0]!;
    ws.open();
    expect(Object.keys(messages(ws)[0]!)).toEqual(["type", "dynamic_variables"]);
  });

  test("with a voice override the first message carries exactly that override and the unchanged dynamic variables", async () => {
    const { agent } = setup();
    const voiceOverride = { tts: { voice_id: "EXAVITQu4vr4xnSDxMaL" } };
    void agent.start({ dynamicVariables: VARIABLES, voiceOverride }).catch(() => undefined);
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0]!;
    ws.open();
    expect(messages(ws)).toEqual([
      { type: "conversation_initiation_client_data", dynamic_variables: VARIABLES, conversation_config_override: voiceOverride },
    ]);
  });

  test("the first message is conversation_initiation_client_data with the dynamic variables; listening starts only after metadata says pcm_16000 both ways", async () => {
    const { agent } = setup();
    const started = agent.start({ dynamicVariables: VARIABLES });
    await waitFor(() => FakeWebSocket.instances.length === 1);
    const ws = FakeWebSocket.instances[0]!;
    ws.open();
    expect(messages(ws)).toEqual([{ type: "conversation_initiation_client_data", dynamic_variables: VARIABLES }]);
    expect(agent.currentState).toBe("starting");
    FakeAudioWorkletNode.instances[0]!.post(new ArrayBuffer(640));
    expect(ws.texts).toHaveLength(1);
    ws.receive(METADATA);
    await started;
    expect(agent.currentState).toBe("listening");
    FakeAudioWorkletNode.instances[0]!.post(new ArrayBuffer(640));
    expect(ws.texts).toHaveLength(2);
  });

  test("metadata with any other audio format fails as unavailable and releases everything", async () => {
    for (const [output, input] of [["pcm_24000", "pcm_16000"], ["pcm_16000", "ulaw_8000"]]) {
      FakeWebSocket.instances = [];
      mic.reset();
      FakeAudioContext.instances = [];
      const { agent } = setup();
      const started = agent.start({ dynamicVariables: VARIABLES });
      await waitFor(() => FakeWebSocket.instances.length === 1);
      const ws = FakeWebSocket.instances[0]!;
      ws.open();
      ws.receive({
        type: "conversation_initiation_metadata",
        conversation_initiation_metadata_event: { agent_output_audio_format: output, user_input_audio_format: input },
      });
      const error = await failure(started);
      expect(error.reason).toBe("unavailable");
      expect(agent.currentState).toBe("error");
      expect(ws.readyState).toBe(3);
      expect(mic.tracks.every((t) => t.stopped)).toBe(true);
      expect(FakeAudioContext.instances.every((ctx) => ctx.closed)).toBe(true);
    }
  });

  test("ping is answered with pong carrying the same event id", async () => {
    const { agent } = setup();
    const ws = await startListening(agent);
    ws.receive({ type: "ping", ping_event: { event_id: 42, ping_ms: 10 } });
    expect(messages(ws).at(-1)).toEqual({ type: "pong", event_id: 42 });
  });

  test("agent audio chunks play back to back as 16 kHz buffers; an interruption stops them at once and drops chunks of that reply", async () => {
    const { agent, player, playing } = setup();
    const speaker = (await player.ensureContext()) as unknown as FakeAudioContext;
    const ws = await startListening(agent);
    const audio = (eventId: number, samples: number) => ({
      type: "audio",
      audio_event: { audio_base_64: base64(new Array(samples).fill(1000)), event_id: eventId },
    });
    ws.receive(audio(1, 16000));
    ws.receive(audio(2, 8000));
    const sources = speaker.bufferSources;
    expect(sources).toHaveLength(2);
    expect(sources[0]!.buffer.sampleRate).toBe(16000);
    expect(sources[0]!.buffer.duration).toBe(1);
    expect(sources[1]!.buffer.duration).toBe(0.5);
    expect(sources[1]!.startedAt!).toBeGreaterThanOrEqual(sources[0]!.startedAt! + 1);
    expect(sources[0]!.buffer.data[0]).toBeCloseTo(1000 / 32768, 6);
    expect(player.isPlaying).toBe(true);

    ws.receive({ type: "interruption", interruption_event: { event_id: 2 } });
    expect(sources.every((s) => s.stopped)).toBe(true);
    expect(player.isPlaying).toBe(false);
    expect(playing.at(-1)).toBe(false);
    ws.receive(audio(2, 8000)); // late chunk of the interrupted reply
    expect(sources).toHaveLength(2);
    ws.receive(audio(3, 8000)); // the next reply plays
    expect(sources).toHaveLength(3);
    expect(sources[2]!.stopped).toBe(false);
  });

  test("client_tool_call is answered with exactly one client_tool_result carrying the tool_call_id, result and is_error", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    ws.receive({
      type: "client_tool_call",
      client_tool_call: { tool_name: "ask_bbff", tool_call_id: "call-7", parameters: { request: "weather" }, event_id: 5, expects_response: true },
    });
    expect(log.tools).toEqual([{ id: "call-7", name: "ask_bbff", parameters: { request: "weather" } }]);
    agent.sendToolResult("call-7", '{"status":"done"}', false);
    const results = messages(ws).filter((m) => m.type === "client_tool_result");
    expect(results).toEqual([{ type: "client_tool_result", tool_call_id: "call-7", result: '{"status":"done"}', is_error: false }]);
    agent.sendToolResult("call-8", '{"status":"failed"}', true);
    expect(messages(ws).at(-1)).toEqual({ type: "client_tool_result", tool_call_id: "call-8", result: '{"status":"failed"}', is_error: true });
  });

  test("user_message and contextual_update go out in the documented shape; a normal close (1000) ends quietly without an error", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    agent.sendUserMessage("an update");
    agent.sendContextualUpdate("some context");
    expect(messages(ws).slice(-2)).toEqual([
      { type: "user_message", text: "an update" },
      { type: "contextual_update", text: "some context" },
    ]);
    ws.serverClose(1000);
    expect(log.ended).toBe(1);
    expect(log.errors).toEqual([]);
    expect(agent.currentState).toBe("idle");
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
  });
});

describe("agent stop", () => {
  test("releases the microphone tracks, the audio nodes, the socket (a plain close) and the audio context", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    const ctx = FakeAudioContext.instances[0]!;
    const node = FakeAudioWorkletNode.instances[0]!;
    agent.stop();

    expect(mic.tracks.length).toBe(1);
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(node.disconnected).toBe(true);
    expect(node.port.closed).toBe(true);
    expect(node.port.onmessage).toBeNull();
    expect(ctx.mediaSources[0]!.disconnected).toBe(true);
    expect(messages(ws).map((m) => m.type)).toEqual(["conversation_initiation_client_data"]);
    expect(ws.readyState).toBe(3);
    expect(ctx.closed).toBe(true);
    expect(agent.currentState).toBe("idle");
    expect(log.states.at(-1)).toBe("idle");
    expect(log.errors).toEqual([]);
    expect(log.ended).toBe(0);

    agent.stop(); // safe to repeat
  });

  test("the ScriptProcessor path is released too", async () => {
    FakeAudioContext.worklet = "reject";
    const { agent } = setup();
    await startListening(agent);
    const ctx = FakeAudioContext.instances[0]!;
    agent.stop();
    expect(ctx.processors[0]!.disconnected).toBe(true);
    expect(ctx.processors[0]!.onaudioprocess).toBeNull();
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(ctx.closed).toBe(true);
  });

  test("stop() while the signed URL is being fetched cancels the start: no microphone, no socket", async () => {
    let release!: (r: Response) => void;
    const { agent } = setup({ replies: [new Promise<Response>((r) => (release = r)) as unknown as Response] });
    const started = agent.start({ dynamicVariables: VARIABLES });
    await waitFor(() => orderLog.includes("session"));
    agent.stop();
    release(sessionReply());
    await started;
    expect(mic.calls).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(agent.currentState).toBe("idle");
  });

  test("stop() while the microphone prompt is open releases the stream when it arrives", async () => {
    const { agent } = setup();
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const original = mic.getUserMedia;
    mic.getUserMedia = async (c: unknown) => {
      await gate;
      return original.call(mic, c);
    };
    const started = agent.start({ dynamicVariables: VARIABLES });
    await waitFor(() => orderLog.includes("session"));
    agent.stop();
    finish();
    await started;
    mic.getUserMedia = original;
    expect(mic.tracks.length).toBe(1);
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(FakeAudioContext.instances).toHaveLength(0);
  });

  test("stop() while the socket is connecting closes it and releases everything", async () => {
    const { agent } = setup();
    const started = agent.start({ dynamicVariables: VARIABLES });
    await waitFor(() => FakeWebSocket.instances.length === 1);
    agent.stop();
    await started;
    expect(FakeWebSocket.instances[0]!.readyState).toBe(3);
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
    expect(agent.currentState).toBe("idle");
  });

  test("a start after stop() works again", async () => {
    const fresh = "wss://api.elevenlabs.io/v1/convai/conversation?conversation_signature=second";
    const { agent } = setup({ replies: [sessionReply(), sessionReply(fresh)] });
    await startListening(agent);
    agent.stop();
    FakeWebSocket.instances = [];
    const ws = await startListening(agent);
    expect(ws.url).toBe(fresh);
    expect(agent.currentState).toBe("listening");
  });

  test("the socket dropping while listening reports socket_failed once and releases everything", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    ws.serverClose(1011);
    expect(log.errors.map((e) => e.reason)).toEqual(["socket_failed"]);
    expect(log.ended).toBe(0);
    expect(agent.currentState).toBe("error");
    expect(mic.tracks.every((t) => t.stopped)).toBe(true);
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
  });
});

describe("agent failures", () => {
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
      const { agent, log } = setup();
      const error = await failure(agent.start({ dynamicVariables: VARIABLES }));
      expect(error.reason).toBe(reason as AgentError["reason"]);
      expect(orderLog).toEqual(["session", "mic"]);
      expect(FakeWebSocket.instances).toHaveLength(0);
      expect(FakeAudioContext.instances).toHaveLength(0);
      expect(agent.currentState).toBe("error");
      expect(log.states).toEqual(["starting", "error"]);
    });
  }

  test("no microphone API at all -> mic_failed", async () => {
    Object.defineProperty(globalThis.navigator, "mediaDevices", { configurable: true, value: undefined });
    const { agent } = setup();
    expect((await failure(agent.start({ dynamicVariables: VARIABLES }))).reason).toBe("mic_failed");
  });

  test("a voice-not-set-up answer from the session function is surfaced and the microphone is never touched", async () => {
    const { agent } = setup({ replies: [json({ error: "voice_not_configured", message: "Voice not configured" }, 503)] });
    const error = await failure(agent.start({ dynamicVariables: VARIABLES }));
    expect(error.reason).toBe("voice");
    expect(error.voiceError).toBeInstanceOf(BbffVoiceError);
    expect((error.voiceError as BbffVoiceError).reason).toBe("not_configured");
    expect(mic.calls).toHaveLength(0);
    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(agent.currentState).toBe("error");
  });

  test("a rate-limited session request carries retryAfterSeconds", async () => {
    const { agent } = setup({ replies: [json({ error: "rate_limited", message: "x" }, 429, { "Retry-After": "12" })] });
    const error = await failure(agent.start({ dynamicVariables: VARIABLES }));
    expect((error.voiceError as BbffVoiceError).reason).toBe("rate_limited");
    expect((error.voiceError as BbffVoiceError).retryAfterSeconds).toBe(12);
  });

  test("a failed start can be tried again", async () => {
    mic.rejectWith = "NotAllowedError";
    const fresh = "wss://api.elevenlabs.io/v1/convai/conversation?conversation_signature=second";
    const { agent } = setup({ replies: [sessionReply(), sessionReply(fresh)] });
    await failure(agent.start({ dynamicVariables: VARIABLES }));
    mic.rejectWith = null;
    const ws = await startListening(agent);
    expect(ws.url).toBe(fresh);
  });

  test("an error raised after words were heard carries only the reason, never the transcript or the signed URL", async () => {
    const { agent, log } = setup();
    const ws = await startListening(agent);
    ws.receive({ type: "user_transcript", user_transcription_event: { user_transcript: "private-words-5521" } });
    ws.serverClose();
    expect(log.errors).toHaveLength(1);
    expect(log.errors[0]!.message).toBe("Voice listening failed: socket_failed");
    expect(JSON.stringify(log.errors[0])).not.toContain("private-words-5521");
    expect(JSON.stringify(log.errors[0])).not.toContain("conversation_signature");
  });
});

describe("agent playback", () => {
  const chunk = (seconds: number) => new Int16Array(16000 * seconds).fill(500);
  const sources = () => FakeAudioContext.instances[0]!.bufferSources;

  test("ensureContext creates the context and an analyser (fft 256) wired to the speakers, and resumes a suspended one", async () => {
    const player = new BbffPlayer();
    const ctx = await player.ensureContext();
    const fake = ctx as unknown as FakeAudioContext;
    expect(fake.analysers).toHaveLength(1);
    expect(fake.analysers[0]!.fftSize).toBe(256);
    expect(fake.analysers[0]!.connectedTo).toBe(fake.destination);
    expect(player.analyser).toBe(fake.analysers[0] as unknown as AnalyserNode);

    fake.state = "suspended";
    expect(await player.ensureContext()).toBe(ctx);
    expect(fake.state).toBe("running");
    expect(fake.resumeCalls).toBe(1);
    expect(FakeAudioContext.instances).toHaveLength(1);
  });

  test("a chunk that arrives after playback started is scheduled after what is already queued", async () => {
    const player = new BbffPlayer();
    const ctx = (await player.ensureContext()) as unknown as FakeAudioContext;
    player.play(chunk(2));
    ctx.currentTime = 0.5;
    player.play(chunk(2));
    expect(sources().map((s) => s.startedAt)).toEqual([0, 2]);
    ctx.currentTime = 9; // long after both ended: the next one starts "now", not in the past
    player.play(chunk(1));
    expect(sources()[2]!.startedAt).toBe(9);
  });

  test("isPlaying is true from the first queued chunk until the last sound ends", async () => {
    const playing: boolean[] = [];
    const player = new BbffPlayer({ onPlaying: (p) => playing.push(p) });
    await player.ensureContext();
    expect(player.isPlaying).toBe(false);
    player.play(chunk(1));
    expect(player.isPlaying).toBe(true);
    sources()[0]!.end();
    expect(player.isPlaying).toBe(false);
    expect(playing).toEqual([true, false]);
  });

  test("interrupt stops the sound and drops the queue", async () => {
    const player = new BbffPlayer();
    const ctx = (await player.ensureContext()) as unknown as FakeAudioContext;
    player.play(chunk(2));
    player.play(chunk(2));
    ctx.currentTime = 1;
    player.interrupt();
    expect(sources().every((s) => s.stopped && s.disconnected)).toBe(true);
    expect(player.isPlaying).toBe(false);
    player.play(chunk(1)); // the queue was dropped: the next chunk starts now
    expect(sources()[2]!.startedAt).toBe(1);
  });

  test("dispose interrupts and closes the context; ensureContext can build a new one", async () => {
    const player = new BbffPlayer();
    await player.ensureContext();
    player.dispose();
    expect(FakeAudioContext.instances[0]!.closed).toBe(true);
    expect(player.analyser).toBeNull();
    await player.ensureContext();
    expect(FakeAudioContext.instances).toHaveLength(2);
  });
});
