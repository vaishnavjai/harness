/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import { bbffChatSync } from "../src/app/lib/bbff-chat-sync";
import { createBbffChatStore } from "./bbff-user-store";
import type { BbffPersona } from "../src/app/lib/bbff-personas";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";
import {
  BASE,
  CONFIG,
  FakeAudioContext,
  FakeAudioWorkletNode,
  FakeWebSocket,
  installVoiceFakes,
  json,
  mic,
} from "./bbff-voice-fakes";

// The packaged app is a file:// page, so the worklet URL in these tests is the one the real app would use.
const PAGE = "file:///C:/Program%20Files/BBFF/resources/app/dist/index.html";
const WORKLET_URL = "file:///C:/Program%20Files/BBFF/resources/app/dist/pcm-worklet.js";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: PAGE });
Reflect.deleteProperty(Element.prototype, "animate");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const { BbffChatPage } = await import("../src/react-app/domains/bbff-chat/bbff-chat-page");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
const { LOCAL_PREFERENCES_KEY } = await import("../src/react-app/kernel/local-preferences-storage");
const { isSleepPhrase, voiceDeadlines } = await import("../src/react-app/domains/bbff-voice/use-bbff-voice");

const electron = () => window as unknown as { __HARNESS_ELECTRON__?: unknown };
electron().__HARNESS_ELECTRON__ = { meta: { distribution: CONFIG } };

afterAll(async () => {
  delete electron().__HARNESS_ELECTRON__;
  if (registeredDom) await GlobalRegistrator.unregister();
});

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const SIGNED_URL = "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent-test&conversation_signature=sig-0001";
const METADATA = {
  type: "conversation_initiation_metadata",
  conversation_initiation_metadata_event: { agent_output_audio_format: "pcm_16000", user_input_audio_format: "pcm_16000" },
};

function persona(id: string, name: string, extra?: Partial<BbffPersona>): BbffPersona {
  return { id, name, emoji: "🌿", accent: "sky", instructions: "", greeting: "", voice_enabled: true, created_at: "2026-11-01T00:00:00Z", ...extra };
}

function sessionFor(userId: string, token: string): SupabaseSession {
  return { accessToken: token, refreshToken: `refresh-${userId}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function fakeProvider(initial: SupabaseSession | null) {
  let session = initial;
  const subscribers = new Set<(s: SupabaseSession | null) => void>();
  const provider: AccessTokenProvider = {
    getToken: async () => session?.accessToken ?? null,
    getSession: async () => session,
    setSession: async (next) => {
      session = next;
      subscribers.forEach((cb) => cb(next));
    },
    signOut: async () => {
      session = null;
      subscribers.forEach((cb) => cb(null));
    },
    subscribe: (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
  };
  return {
    provider,
    switchTo(next: SupabaseSession | null) {
      session = next;
      subscribers.forEach((cb) => cb(next));
    },
  };
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

// ---- the fake backend: personas, chat stream and the agent-session function, all behind one fetch ----

type Headers = Record<string, string>;

class ChatCall {
  readonly body: { message: string; sessionId: string; bbffId?: string };
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private finished = false;
  readonly stream: ReadableStream<Uint8Array>;
  private readonly encoder = new TextEncoder();

  constructor(
    rawBody: string,
    readonly headers: Headers,
    readonly signal: AbortSignal | undefined,
  ) {
    this.body = JSON.parse(rawBody);
    this.stream = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.controller = c;
      },
      cancel: () => {
        this.finished = true;
      },
    });
  }

  private write(line: unknown): void {
    if (this.finished) return;
    try {
      this.controller.enqueue(this.encoder.encode(`${JSON.stringify(line)}\n`));
    } catch {
      this.finished = true;
    }
  }
  /** A piece of the streamed reply. */
  item(content: string): void {
    this.write({ type: "item", content });
  }
  end(): void {
    this.write({ type: "end" });
    if (this.finished) return;
    this.finished = true;
    try {
      this.controller.close();
    } catch {
      /* already closed */
    }
  }
}

function createBackend(personas: BbffPersona[] = []) {
  const backend = {
    chats: [] as ChatCall[],
    sessionRequests: [] as Headers[],
    unexpected: [] as string[],
    chatStatus: 200,
    sessionHandler: (): Response => json({ signedUrl: SIGNED_URL, expiresAt: 1_800_000_060_000 }),
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = { ...(init?.headers as Headers) };
    if (url.startsWith(`${BASE}/rest/v1/bbffs?`)) return json(personas);
    if (url === `${BASE}/functions/v1/bbff-n8n-chat`) {
      if (backend.chatStatus !== 200) return json({ error: "server" }, backend.chatStatus);
      const call = new ChatCall(String(init?.body), headers, init?.signal ?? undefined);
      backend.chats.push(call);
      return new Response(call.stream, { status: 200 });
    }
    if (url === `${BASE}/functions/v1/bbff-voice-agent-token`) {
      backend.sessionRequests.push(headers);
      return backend.sessionHandler();
    }
    backend.unexpected.push(url);
    return new Response("", { status: 500 });
  }) as typeof fetch;
  return backend;
}

// ---- rendering helpers ----

const originalFetch = globalThis.fetch;
const originalSync = bbffChatSync.syncChat;
let syncs: string[];
let container: HTMLDivElement;
let root: Root;
let unmounted: boolean;
let restoreFakes: () => void;
const originalDeadline = voiceDeadlines.chat;

beforeEach(() => {
  restoreFakes = installVoiceFakes();
  syncs = [];
  bbffChatSync.syncChat = async (chatId: string) => {
    syncs.push(chatId);
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  unmounted = false;
});

afterEach(async () => {
  if (!unmounted) {
    await act(async () => {
      root.unmount();
    });
  }
  container.remove();
  globalThis.fetch = originalFetch;
  bbffChatSync.syncChat = originalSync;
  voiceDeadlines.chat = originalDeadline;
  restoreFakes();
});

async function settle(ms = 15) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const modeText = () => byTestId("bbff-voice-mode")?.textContent ?? "";
const noticeText = () => byTestId("bbff-voice-notice")?.querySelector("span")?.textContent ?? null;
const micButton = () => byTestId("bbff-voice-mic") as HTMLButtonElement | null;

function choosePersona(value: string) {
  const picker = byTestId("bbff-persona-picker") as HTMLSelectElement;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(picker, value);
  picker.dispatchEvent(new Event("change", { bubbles: true }));
}

type MountOptions = {
  session?: SupabaseSession | null;
  personas?: BbffPersona[];
  lastPersona?: string;
  seed?: Array<["user" | "assistant", string]>;
  seedPersona?: string;
  storedPreferences?: Record<string, unknown>;
};

async function mount(options: MountOptions = {}) {
  const backend = createBackend(options.personas ?? []);
  const store = createBbffChatStore({ storage: memoryStorage() });
  if (options.lastPersona) store.setLastPersona(options.lastPersona);
  let chatId: string | undefined;
  if (options.seed) {
    const chat = store.createChat({ bbffId: options.seedPersona ?? null });
    for (const [role, content] of options.seed) store.appendMessage(chat.id, { role, content });
    chatId = chat.id;
  }
  const session = options.session === undefined ? sessionFor("user-a", "token-a") : options.session;
  const tokens = fakeProvider(session);
  const page = <BbffChatPage chatId={chatId} chatOptions={{ storeFor: () => store, tokenProvider: tokens.provider }} />;
  window.localStorage.removeItem(LOCAL_PREFERENCES_KEY);
  if (options.storedPreferences) {
    window.localStorage.setItem(LOCAL_PREFERENCES_KEY, JSON.stringify(options.storedPreferences));
  }
  await act(async () => {
    root.render(<LocalProvider>{page}</LocalProvider>);
  });
  await settle();
  return { backend, store, tokens };
}

/** Clicks the microphone button, opens the fake agent socket and answers its metadata. */
async function startVoice() {
  await act(async () => {
    micButton()!.click();
  });
  await settle();
  const ws = FakeWebSocket.instances[0];
  expect(ws).toBeDefined();
  await act(async () => {
    ws!.open();
    ws!.receive(METADATA);
  });
  await settle();
  return ws!;
}

async function hear(ws: FakeWebSocket, message: unknown) {
  await act(async () => {
    ws.receive(message);
  });
  await settle();
}

/** The user's final transcript. */
const say = (ws: FakeWebSocket, text: string) =>
  hear(ws, { type: "user_transcript", user_transcription_event: { user_transcript: text } });
/** What the agent says aloud (its text). */
const agentSays = (ws: FakeWebSocket, text: string) =>
  hear(ws, { type: "agent_response", agent_response_event: { agent_response: text } });
const toolCall = (ws: FakeWebSocket, name: string, parameters: Record<string, unknown>, id = "call-1") =>
  hear(ws, {
    type: "client_tool_call",
    client_tool_call: { tool_name: name, tool_call_id: id, parameters, event_id: 1, expects_response: true },
  });

function base64(samples: number[]): string {
  const bytes = new Uint8Array(new Int16Array(samples).buffer);
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

const audio = (eventId: number, samples = 16000) => ({
  type: "audio",
  audio_event: { audio_base_64: base64(new Array(samples).fill(1000)), event_id: eventId },
});

type Sent = Record<string, unknown> & { type?: string };
const sent = (ws: FakeWebSocket) => ws.texts.map((text) => JSON.parse(text) as Sent);
const toolResults = (ws: FakeWebSocket) =>
  sent(ws)
    .filter((m) => m.type === "client_tool_result")
    .map((m) => ({
      id: m.tool_call_id as string,
      isError: m.is_error as boolean,
      ...(JSON.parse(String(m.result)) as { status: string; text?: string }),
    }));
const updates = (ws: FakeWebSocket) => sent(ws).filter((m) => m.type === "user_message").map((m) => String(m.text));

async function chatPush(call: ChatCall, ...parts: string[]) {
  await act(async () => {
    for (const part of parts) call.item(part);
  });
  await settle();
}

async function chatEnd(call: ChatCall) {
  await act(async () => {
    call.end();
  });
  await settle();
}

/** The audio context the page made first (in the click) plays the agent; the one made later listens. */
const speakerContext = () => FakeAudioContext.instances[0]!;
const micContext = () => FakeAudioContext.instances[1]!;
const stored = (store: ReturnType<typeof createBbffChatStore>) =>
  store.getChat(store.listChats()[0]!.id)!.messages.map((m) => [m.role, m.content]);
const overlayOpen = () => byTestId("bbff-voice-overlay") !== null;

function expectEverythingReleased(ws: FakeWebSocket) {
  expect(overlayOpen()).toBe(false);
  expect(ws.readyState).toBe(3);
  expect(mic.tracks.length).toBeGreaterThan(0);
  expect(mic.tracks.every((track) => track.stopped)).toBe(true);
  expect(FakeAudioContext.instances.length).toBeGreaterThan(0);
  expect(FakeAudioContext.instances.every((ctx) => ctx.closed)).toBe(true);
}

// ---------------------------------------------------------------------------------------------

describe("voice button and overlay", () => {
  test("the microphone button is in the composer of a BBFF build, and nothing is requested before it is clicked", async () => {
    const { backend } = await mount();
    const button = micButton();
    expect(button).not.toBeNull();
    expect(button!.disabled).toBe(false);
    expect(button!.getAttribute("aria-label")).toBe(t("bbff_voice.start"));
    expect(overlayOpen()).toBe(false);
    expect(backend.sessionRequests).toHaveLength(0);
    expect(mic.calls).toHaveLength(0);
    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  test("outside a BBFF build there is no voice button", async () => {
    const saved = electron().__HARNESS_ELECTRON__;
    electron().__HARNESS_ELECTRON__ = { meta: { distribution: { supabaseUrl: "", supabaseAnonKey: "" } } };
    try {
      await mount();
      expect(byTestId("bbff-chat-page")).not.toBeNull();
      expect(micButton()).toBeNull();
    } finally {
      electron().__HARNESS_ELECTRON__ = saved;
    }
  });

  test("a persona with voice turned off has no voice button; one with voice on, or none, has it", async () => {
    const quiet = persona(ID_B, "Quiet", { voice_enabled: false });
    const coach = persona(ID_A, "Coach");
    await mount({ personas: [coach, quiet], lastPersona: ID_B });
    expect(micButton()).toBeNull();
    await act(async () => {
      choosePersona(ID_A);
    });
    expect(micButton()).not.toBeNull();
    await act(async () => {
      choosePersona("");
    });
    expect(micButton()).not.toBeNull();
    await act(async () => {
      choosePersona(ID_B);
    });
    expect(micButton()).toBeNull();
  });

  test("signed out: the button is disabled and a click starts nothing", async () => {
    const { backend } = await mount({ session: null });
    const button = micButton()!;
    expect(button.disabled).toBe(true);
    await act(async () => {
      button.click();
    });
    await settle();
    expect(overlayOpen()).toBe(false);
    expect(backend.sessionRequests).toHaveLength(0);
    expect(mic.calls).toHaveLength(0);
  });

  test("start: the signed URL is fetched with the user's token, the microphone is asked for, the worklet loads from next to index.html, and the overlay says listening once the agent is ready", async () => {
    const { backend } = await mount();
    await act(async () => {
      micButton()!.click();
    });
    expect(overlayOpen()).toBe(true);
    expect(modeText()).toBe(t("bbff_voice.mode_starting"));
    await settle();
    expect(backend.sessionRequests).toHaveLength(1);
    expect(backend.sessionRequests[0]!.Authorization).toBe("Bearer token-a");
    expect(backend.sessionRequests[0]!.apikey).toBe("fake-anon-key");
    expect(mic.calls).toHaveLength(1);

    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe(SIGNED_URL);
    expect(ws.protocols).toBeUndefined();
    // Worklet path: this is the URL the packaged app would load.
    expect(micContext().modulesLoaded).toEqual([WORKLET_URL]);
    expect(FakeAudioWorkletNode.instances).toHaveLength(1);
    expect(micContext().processors).toHaveLength(0);

    await act(async () => {
      ws.open();
    });
    expect(modeText()).toBe(t("bbff_voice.mode_starting"));
    await act(async () => {
      ws.receive(METADATA);
    });
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
    expect(byTestId("bbff-voice-interim")?.textContent).toBe(t("bbff_voice.prompt"));
  });

  test("worklet frames reach the socket", async () => {
    await mount();
    const ws = await startVoice();
    await act(async () => {
      FakeAudioWorkletNode.instances[0]!.post(new Int16Array([7, 8, 9]).buffer);
    });
    expect(sent(ws).at(-1)).toEqual({ user_audio_chunk: base64([7, 8, 9]) });
    expect(ws.frames).toHaveLength(0);
  });

  test("when the worklet cannot load, the fallback carries a whole turn: audio frames go out and a spoken line lands in the thread", async () => {
    FakeAudioContext.worklet = "reject";
    const { store } = await mount();
    const ws = await startVoice();
    expect(FakeAudioWorkletNode.instances).toHaveLength(0);
    expect(micContext().processors).toHaveLength(1);
    await act(async () => {
      micContext().processors[0]!.feed(new Float32Array(4800).fill(0.25));
    });
    const chunks = sent(ws).filter((m) => "user_audio_chunk" in m);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks.every((m) => atob(String(m.user_audio_chunk)).length === 640)).toBe(true);
    await say(ws, "hello from the fallback");
    expect(stored(store)).toEqual([["user", "hello from the fallback"]]);
  });

  test("the overlay shows the words as they are heard, and lights the microphone meter while the service hears speech", async () => {
    await mount();
    const ws = await startVoice();
    expect(byTestId("bbff-voice-mic-level")?.getAttribute("data-active")).toBe("false");
    await hear(ws, { type: "vad_score", vad_score_event: { vad_score: 0.9 } });
    expect(byTestId("bbff-voice-mic-level")?.getAttribute("data-active")).toBe("true");
    expect(modeText()).toBe(t("bbff_voice.mode_hearing"));
    await say(ws, "what is the weather");
    expect(byTestId("bbff-voice-interim")?.textContent).toBe("what is the weather");
    await hear(ws, { type: "vad_score", vad_score_event: { vad_score: 0.1 } });
    expect(byTestId("bbff-voice-mic-level")?.getAttribute("data-active")).toBe("false");
  });

  test("Escape and the exit button both end voice and release the microphone, the socket and the audio contexts", async () => {
    await mount();
    for (const how of ["escape", "button"] as const) {
      FakeWebSocket.instances = [];
      const ws = await startVoice();
      expect(overlayOpen()).toBe(true);
      await act(async () => {
        if (how === "escape") window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        else (byTestId("bbff-voice-exit") as HTMLButtonElement).click();
      });
      await settle();
      expectEverythingReleased(ws);
      expect(micButton()!.disabled).toBe(false);
      mic.reset();
      FakeAudioContext.instances = [];
    }
  });
});

describe("a spoken turn", () => {
  test("small talk: the user's words and the agent's reply land in the thread, stored and synced, with no chat request", async () => {
    const { backend, store } = await mount({ personas: [persona(ID_A, "Coach")], lastPersona: ID_A });
    const ws = await startVoice();
    await say(ws, "How are you today?");
    await agentSays(ws, "Doing well, thanks.");
    expect(backend.chats).toHaveLength(0);
    expect(stored(store)).toEqual([
      ["user", "How are you today?"],
      ["assistant", "Doing well, thanks."],
    ]);
    expect(store.getChat(store.listChats()[0]!.id)!.bbffId).toBe(ID_A);
    expect(syncs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(syncs)).toEqual(new Set([store.listChats()[0]!.id]));
    expect(container.textContent).toContain("How are you today?");
    expect(container.textContent).toContain("Doing well, thanks.");
  });

  test("agent audio is played back to back, and the overlay shows speaking until the last sound ends", async () => {
    await mount();
    const ws = await startVoice();
    await hear(ws, audio(1, 16000));
    await hear(ws, audio(2, 16000));
    await hear(ws, audio(3, 8000));
    const sources = speakerContext().bufferSources;
    expect(sources.map((s) => s.buffer.duration)).toEqual([1, 1, 0.5]);
    const starts = sources.map((s) => s.startedAt!);
    expect(starts[1]!).toBeGreaterThanOrEqual(starts[0]! + 1);
    expect(starts[2]!).toBeGreaterThanOrEqual(starts[1]! + 1);
    expect(modeText()).toBe(t("bbff_voice.mode_speaking"));

    await act(async () => {
      for (const source of sources) source.end();
    });
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
  });

  test("barge-in: the agent's interruption silences what is playing and drops the rest of that reply; the next reply is played", async () => {
    await mount();
    const ws = await startVoice();
    await hear(ws, audio(1));
    expect(modeText()).toBe(t("bbff_voice.mode_speaking"));
    await hear(ws, { type: "interruption", interruption_event: { event_id: 1 } });
    expect(speakerContext().bufferSources[0]!.stopped).toBe(true);
    expect(modeText()).not.toBe(t("bbff_voice.mode_speaking"));
    await hear(ws, audio(1)); // late chunk of the interrupted reply
    expect(speakerContext().bufferSources).toHaveLength(1);
    await hear(ws, audio(2));
    expect(speakerContext().bufferSources).toHaveLength(2);
    expect(speakerContext().bufferSources[1]!.stopped).toBe(false);
    expect(modeText()).toBe(t("bbff_voice.mode_speaking"));
  });

  test("ask_bbff runs the BBFF chat path once and answers the tool with the full reply", async () => {
    const { backend, store } = await mount({ personas: [persona(ID_A, "Coach")], lastPersona: ID_A });
    const ws = await startVoice();
    await say(ws, "How tall is Everest?");
    await toolCall(ws, "ask_bbff", { request: "How tall is Everest?" });
    expect(backend.chats).toHaveLength(1);
    const call = backend.chats[0]!;
    expect(call.body).toEqual({ message: "How tall is Everest?", sessionId: store.listChats()[0]!.id, bbffId: ID_A });
    expect(call.headers.Authorization).toBe("Bearer token-a");
    expect(modeText()).toBe(t("bbff_voice.mode_thinking"));
    expect(toolResults(ws)).toEqual([]);

    await chatPush(call, "About 8,849 ", "metres.");
    await chatEnd(call);
    expect(toolResults(ws)).toEqual([{ id: "call-1", isError: false, status: "done", text: "About 8,849 metres." }]);
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
    await agentSays(ws, "Everest is about 8,849 metres.");
    // The spoken question is stored once, the full answer once, then what the agent said.
    expect(stored(store)).toEqual([
      ["user", "How tall is Everest?"],
      ["assistant", "About 8,849 metres."],
      ["assistant", "Everest is about 8,849 metres."],
    ]);
  });

  test("a spoken line while the BBFF reply streams is stored after that reply, not inside it", async () => {
    const { backend, store } = await mount();
    const ws = await startVoice();
    await say(ws, "first question");
    await toolCall(ws, "ask_bbff", { request: "first question" });
    await chatPush(backend.chats[0]!, "Part one.");
    await say(ws, "actually a different question");
    expect(stored(store)).toEqual([["user", "first question"]]);
    await chatEnd(backend.chats[0]!);
    expect(stored(store)).toEqual([
      ["user", "first question"],
      ["assistant", "Part one."],
      ["user", "actually a different question"],
    ]);
    expect(backend.chats).toHaveLength(1);
  });

  test("sleep phrases end voice; the same words inside a longer sentence are just a spoken line", async () => {
    const { backend, store } = await mount();
    let ws = await startVoice();
    await say(ws, "stop the timer please");
    expect(overlayOpen()).toBe(true);
    await say(ws, "Don't stop.");
    expect(overlayOpen()).toBe(true);
    expect(backend.chats).toHaveLength(0);

    await say(ws, "Goodbye!");
    expectEverythingReleased(ws);
    expect(stored(store)).toEqual([
      ["user", "stop the timer please"],
      ["user", "Don't stop."],
    ]);

    // And again from a fresh start: a new session works after an exit.
    FakeWebSocket.instances = [];
    mic.reset();
    FakeAudioContext.instances = [];
    ws = await startVoice();
    await say(ws, "that's all");
    expectEverythingReleased(ws);
    expect(stored(store)).toHaveLength(2);
  });

  test("a new session after an exit starts clean and plays the agent again", async () => {
    const { store } = await mount();
    let ws = await startVoice();
    await act(async () => {
      (byTestId("bbff-voice-exit") as HTMLButtonElement).click();
    });
    await settle();
    FakeWebSocket.instances = [];
    FakeAudioContext.instances = [];
    mic.reset();
    ws = await startVoice();
    await say(ws, "back again");
    await agentSays(ws, "Welcome back.");
    await hear(ws, audio(1));
    expect(stored(store)).toEqual([
      ["user", "back again"],
      ["assistant", "Welcome back."],
    ]);
    expect(speakerContext().bufferSources).toHaveLength(1);
  });
});

describe("tool calls", () => {
  test("a tool call that does not follow a new user utterance is refused and starts nothing", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    await toolCall(ws, "ask_bbff", { request: "sneaky request" }, "call-0");
    expect(backend.chats).toHaveLength(0);
    expect(toolResults(ws)).toEqual([expect.objectContaining({ id: "call-0", isError: true, status: "failed" })]);

    await say(ws, "a real question");
    await toolCall(ws, "ask_bbff", { request: "a real question" }, "call-1");
    expect(backend.chats).toHaveLength(1);
    await chatPush(backend.chats[0]!, "Answer.");
    await chatEnd(backend.chats[0]!);
    // One utterance, one call: a second call with no new utterance is refused too.
    await toolCall(ws, "ask_bbff", { request: "a real question again" }, "call-2");
    expect(backend.chats).toHaveLength(1);
    expect(toolResults(ws).map((r) => [r.id, r.status, r.isError])).toEqual([
      ["call-0", "failed", true],
      ["call-1", "done", false],
      ["call-2", "failed", true],
    ]);
  });

  test("ask_bbff while a reply is still streaming answers busy", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    await say(ws, "first");
    await toolCall(ws, "ask_bbff", { request: "first" }, "call-1");
    await chatPush(backend.chats[0]!, "Working on it.");
    await say(ws, "second");
    await toolCall(ws, "ask_bbff", { request: "second" }, "call-2");
    expect(backend.chats).toHaveLength(1);
    expect(toolResults(ws)).toEqual([expect.objectContaining({ id: "call-2", status: "busy" })]);
    await chatEnd(backend.chats[0]!);
    expect(toolResults(ws).map((r) => [r.id, r.status])).toEqual([
      ["call-2", "busy"],
      ["call-1", "done"],
    ]);
  });

  test("a reply slower than the deadline answers still_running, then reaches the agent as an update once the speaker is quiet", async () => {
    voiceDeadlines.chat = 40;
    const { backend } = await mount();
    const ws = await startVoice();
    await say(ws, "a long question");
    await toolCall(ws, "ask_bbff", { request: "a long question" });
    await hear(ws, audio(1)); // the agent is talking ("one moment")
    await settle(80);
    expect(toolResults(ws)).toEqual([expect.objectContaining({ id: "call-1", status: "still_running" })]);
    expect(modeText()).toBe(t("bbff_voice.mode_speaking"));

    await chatPush(backend.chats[0]!, "The slow </result> answer.");
    await chatEnd(backend.chats[0]!);
    expect(updates(ws)).toEqual([]); // the speaker is still busy
    await act(async () => {
      for (const source of speakerContext().bufferSources) source.end();
    });
    await settle();
    expect(updates(ws)).toHaveLength(1);
    expect(updates(ws)[0]).toStartWith("[app update, not from the user] <result>");
    expect(updates(ws)[0]).toContain("The slow  answer.");
    expect(updates(ws)[0]).toEndWith("</result> Give a one or two sentence spoken summary.");
    expect(toolResults(ws)).toHaveLength(1);
  });

  test("the persona's name, instructions and greeting and the last 6 thread lines go to the agent at start; no persona sends empty ones", async () => {
    const coach = persona(ID_A, "Coach", { instructions: "Be brief.", greeting: "Hello, coach here!" });
    const lines = Array.from({ length: 8 }, (_, i): ["user" | "assistant", string] => [
      i % 2 === 0 ? "user" : "assistant",
      `line ${i + 1} ${"x".repeat(i === 7 ? 400 : 0)}`,
    ]);
    await mount({ personas: [coach], seed: lines, seedPersona: ID_A });
    let ws = await startVoice();
    const [first, second] = sent(ws);
    expect(first).toEqual({
      type: "conversation_initiation_client_data",
      dynamic_variables: { mode: "chat", persona_name: "Coach", persona_instructions: "Be brief.", first_line: "Hello, coach here!" },
    });
    expect(second!.type).toBe("contextual_update");
    const context = String(second!.text);
    expect(context).not.toContain("line 1 ");
    expect(context).not.toContain("line 2 ");
    for (const n of [3, 4, 5, 6, 7, 8]) expect(context).toContain(`line ${n} `);
    expect(context).not.toContain("x".repeat(301));
    expect(sent(ws)).toHaveLength(2);

    await act(async () => {
      root.unmount();
    });
    FakeWebSocket.instances = [];
    FakeAudioContext.instances = [];
    mic.reset();
    root = createRoot(container);
    await mount();
    ws = await startVoice();
    expect(sent(ws)).toEqual([
      {
        type: "conversation_initiation_client_data",
        dynamic_variables: { mode: "chat", persona_name: "", persona_instructions: "", first_line: t("bbff_voice.first_line_chat") },
      },
    ]);
  });

  test("the voice chosen in settings is the one asked for when voice starts", async () => {
    await mount({ storedPreferences: { bbffVoice: "george" } });
    const ws = await startVoice();
    expect(sent(ws)[0]).toEqual({
      type: "conversation_initiation_client_data",
      dynamic_variables: { mode: "chat", persona_name: "", persona_instructions: "", first_line: t("bbff_voice.first_line_chat") },
      conversation_config_override: { tts: { voice_id: "JBFqnCBsd6RMkjVDRZzb" } },
    });
  });

  test("run_harness_task is refused in Chat", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    await say(ws, "build me a website");
    await toolCall(ws, "run_harness_task", { task: "build me a website" });
    expect(backend.chats).toHaveLength(0);
    expect(toolResults(ws)).toEqual([expect.objectContaining({ id: "call-1", isError: true, status: "failed" })]);
  });
});

describe("isSleepPhrase", () => {
  test("matches the whole utterance only", () => {
    for (const phrase of ["stop", "Stop.", " go  to sleep ", "Goodbye!", "bye", "That's all", "that’s all", "thats all", "never mind", "nevermind", "exit voice", "pause", "Stop listening."]) {
      expect(isSleepPhrase(phrase)).toBe(true);
    }
    for (const phrase of ["stop the timer", "don't stop", "please stop listening to music", "bye bye", "goodbye for now", "say goodbye", "what does pause mean", ""]) {
      expect(isSleepPhrase(phrase)).toBe(false);
    }
  });
});

describe("session end", () => {
  test("sign-out stops everything at once", async () => {
    const { tokens } = await mount();
    const ws = await startVoice();
    await act(async () => {
      tokens.switchTo(null);
    });
    await settle();
    expectEverythingReleased(ws);
    expect(micButton()!.disabled).toBe(true);
  });

  test("a different user signing in stops everything", async () => {
    const { tokens } = await mount();
    const ws = await startVoice();
    await act(async () => {
      tokens.switchTo(sessionFor("user-b", "token-b"));
    });
    await settle();
    expectEverythingReleased(ws);
  });

  test("a token refresh for the same user keeps the session, and the next request carries the new token", async () => {
    const { backend, tokens } = await mount();
    const ws = await startVoice();
    await act(async () => {
      tokens.switchTo(sessionFor("user-a", "token-a-refreshed"));
    });
    await settle();
    expect(overlayOpen()).toBe(true);
    expect(ws.readyState).toBe(1);
    expect(mic.tracks.every((track) => !track.stopped)).toBe(true);
    await say(ws, "still here");
    await toolCall(ws, "ask_bbff", { request: "still here" });
    expect(backend.chats[0]!.headers.Authorization).toBe("Bearer token-a-refreshed");
    await chatPush(backend.chats[0]!, "Yes.");
    await chatEnd(backend.chats[0]!);
  });

  test("leaving the page (unmount) releases the microphone, the socket and both audio contexts", async () => {
    await mount();
    const ws = await startVoice();
    await act(async () => {
      root.unmount();
    });
    unmounted = true;
    expect(ws.readyState).toBe(3);
    expect(mic.tracks.every((track) => track.stopped)).toBe(true);
    expect(FakeAudioContext.instances.every((ctx) => ctx.closed)).toBe(true);
  });

  test("the window closing (pagehide) ends voice", async () => {
    await mount();
    const ws = await startVoice();
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
    });
    await settle();
    expectEverythingReleased(ws);
  });

  test("switching to a persona with voice off ends voice and removes the button", async () => {
    await mount({ personas: [persona(ID_A, "Coach"), persona(ID_B, "Quiet", { voice_enabled: false })], lastPersona: ID_A });
    const ws = await startVoice();
    await act(async () => {
      choosePersona(ID_B);
    });
    await settle();
    expectEverythingReleased(ws);
    expect(micButton()).toBeNull();
  });
});

describe("problems are shown, not hidden", () => {
  test("voice not set up on the server: a plain notice with Try again, no microphone prompt, and Try again works once it is set up", async () => {
    const { backend } = await mount();
    backend.sessionHandler = () => json({ error: "voice_not_configured", message: "internal detail" }, 503);
    await act(async () => {
      micButton()!.click();
    });
    await settle();
    expect(noticeText()).toBe("Voice isn't set up yet.");
    expect(container.textContent).not.toContain("internal detail");
    expect(mic.calls).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(modeText()).toBe(t("bbff_voice.mode_idle"));

    backend.sessionHandler = () => json({ signedUrl: SIGNED_URL, expiresAt: 1_800_000_060_000 });
    const retry = byTestId("bbff-voice-notice")!.querySelector("button") as HTMLButtonElement;
    expect(retry.textContent).toBe(t("bbff_voice.retry"));
    await act(async () => {
      retry.click();
    });
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);
    await act(async () => {
      FakeWebSocket.instances[0]!.open();
      FakeWebSocket.instances[0]!.receive(METADATA);
    });
    expect(byTestId("bbff-voice-notice")).toBeNull();
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
  });

  test("microphone blocked: the notice says so and nothing stays open", async () => {
    await mount();
    mic.rejectWith = "NotAllowedError";
    await act(async () => {
      micButton()!.click();
    });
    await settle();
    expect(noticeText()).toBe(t("bbff_voice.error_mic_denied"));
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(mic.tracks).toHaveLength(0);
    // Only the speaker's audio context exists: the listening side stops before it makes one.
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(modeText()).toBe(t("bbff_voice.mode_idle"));
  });

  test("the agent connection dropping shows a notice; Try again opens a new one", async () => {
    await mount();
    const ws = await startVoice();
    await act(async () => {
      ws.serverClose(1011);
    });
    await settle();
    expect(noticeText()).toBe(t("bbff_voice.error_socket_failed"));
    expect(mic.tracks.every((track) => track.stopped)).toBe(true);
    await act(async () => {
      (byTestId("bbff-voice-notice")!.querySelector("button") as HTMLButtonElement).click();
    });
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(2);
    await act(async () => {
      FakeWebSocket.instances[1]!.open();
      FakeWebSocket.instances[1]!.receive(METADATA);
    });
    expect(byTestId("bbff-voice-notice")).toBeNull();
  });

  test("session limit (429): the notice appears with Try again, no socket opens, and Try again works once the limit has passed", async () => {
    const { backend } = await mount();
    backend.sessionHandler = () => json({ error: "rate_limited", message: "x" }, 429, { "Retry-After": "30" });
    await act(async () => {
      micButton()!.click();
    });
    await settle();
    expect(noticeText()).toBe(t("bbff_voice.error_rate_limited"));
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(mic.calls).toHaveLength(0);

    backend.sessionHandler = () => json({ signedUrl: SIGNED_URL, expiresAt: 1_800_000_060_000 });
    await act(async () => {
      (byTestId("bbff-voice-notice")!.querySelector("button") as HTMLButtonElement).click();
    });
    await settle();
    await act(async () => {
      FakeWebSocket.instances[0]!.open();
      FakeWebSocket.instances[0]!.receive(METADATA);
    });
    expect(byTestId("bbff-voice-notice")).toBeNull();
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
  });

  test("daily limit: the notice stays, and no socket is opened while the limit holds", async () => {
    const { backend } = await mount();
    backend.sessionHandler = () => json({ error: "daily_limit_reached", message: "x" }, 429, { "Retry-After": "3600" });
    await act(async () => {
      micButton()!.click();
    });
    await settle();
    expect(noticeText()).toBe(t("bbff_voice.error_daily_limit"));
    await act(async () => {
      (byTestId("bbff-voice-notice")!.querySelector("button") as HTMLButtonElement).click();
    });
    await settle();
    expect(noticeText()).toBe(t("bbff_voice.error_daily_limit"));
    expect(backend.sessionRequests).toHaveLength(2);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  test("a chat error shows in the overlay as well as on the page, and the tool is answered failed", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    backend.chatStatus = 500;
    await say(ws, "this will fail");
    await toolCall(ws, "ask_bbff", { request: "this will fail" });
    const pageLine = byTestId("bbff-error-line")?.querySelector("span")?.textContent;
    expect(pageLine).toBeTruthy();
    expect(noticeText()).toBe(pageLine ?? null);
    expect(overlayOpen()).toBe(true);
    expect(toolResults(ws)).toEqual([expect.objectContaining({ id: "call-1", status: "failed", isError: false })]);
  });
});

describe("privacy: what was said and heard never leaves the screen", () => {
  const SECRETS = ["PRIVTRANSCRIPT-4711", "PRIVREPLY-9182", "PRIVSIGNED-5521", "PRIVUSER-7743"];
  const METHODS = ["log", "info", "warn", "error", "debug", "trace"] as const;

  test("a full turn, then the failure paths: nothing sensitive reaches any console method", async () => {
    const seen: string[] = [];
    const saved = METHODS.map((method) => [method, console[method]] as const);
    for (const method of METHODS) {
      console[method] = ((...args: unknown[]) => {
        seen.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}\n${a.stack ?? ""}` : String(a))).join(" "));
      }) as typeof console.log;
    }
    try {
      const { backend } = await mount({ session: sessionFor("user-a", "PRIVUSER-7743") });
      const signed = "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=a&conversation_signature=PRIVSIGNED-5521";
      backend.sessionHandler = () => json({ signedUrl: signed, expiresAt: 1_800_000_060_000 });
      const ws = await startVoice();
      expect(ws.url).toBe(signed);
      await say(ws, "PRIVTRANSCRIPT-4711 tell me");
      await toolCall(ws, "ask_bbff", { request: "PRIVTRANSCRIPT-4711 tell me" });
      await chatPush(backend.chats[0]!, "PRIVREPLY-9182 is the answer. Second.");
      await chatEnd(backend.chats[0]!);

      // Failure paths: the chat failing, an unparseable message, the socket dropping, the session call failing.
      backend.chatStatus = 500;
      await say(ws, "PRIVTRANSCRIPT-4711 again");
      await toolCall(ws, "ask_bbff", { request: "PRIVTRANSCRIPT-4711 again" }, "call-2");
      await act(async () => {
        ws.receive("{ PRIVTRANSCRIPT-4711 not json");
        ws.serverClose(1011);
      });
      await settle();
      backend.sessionHandler = () => json({ error: "upstream_error", message: "PRIVREPLY-9182 PRIVSIGNED-5521" }, 502);
      await act(async () => {
        (byTestId("bbff-voice-notice")!.querySelector("button") as HTMLButtonElement).click();
      });
      await settle();
      const text = container.textContent ?? "";
      expect(text).not.toContain("PRIVSIGNED-5521");
      expect(text).not.toContain("PRIVUSER-7743");
    } finally {
      for (const [method, original] of saved) console[method] = original;
    }
    for (const secret of SECRETS) {
      expect(seen.filter((line) => line.includes(secret))).toEqual([]);
    }
  });

  test("the voice code has no logging and no toast calls at all", () => {
    const root = join(import.meta.dir, "..", "src");
    const dir = join(root, "react-app", "domains", "bbff-voice");
    const files = [
      ...readdirSync(dir).map((name) => join(dir, name)),
      join(root, "app", "lib", "bbff-voice-api.ts"),
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source.includes("console.")).toBe(false);
      expect(source.includes("sonner")).toBe(false);
      expect(/\btoast\b/.test(source)).toBe(false);
    }
  });
});
