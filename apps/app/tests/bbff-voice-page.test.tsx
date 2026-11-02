/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import { createBbffChatStore } from "../src/app/lib/bbff-chat-store";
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
  wav,
} from "./bbff-voice-fakes";

// The packaged app is a file:// page, so the worklet URL in these tests is the one the real app would use.
const PAGE = "file:///C:/Program%20Files/BBFF/resources/app/dist/index.html";
const WORKLET_URL = "file:///C:/Program%20Files/BBFF/resources/app/dist/pcm-worklet.js";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: PAGE });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const { BbffChatPage } = await import("../src/react-app/domains/bbff-chat/bbff-chat-page");
const { isSleepPhrase } = await import("../src/react-app/domains/bbff-voice/use-bbff-voice");

const electron = () => window as unknown as { __HARNESS_ELECTRON__?: unknown };
electron().__HARNESS_ELECTRON__ = { meta: { distribution: CONFIG } };

afterAll(async () => {
  delete electron().__HARNESS_ELECTRON__;
  if (registeredDom) await GlobalRegistrator.unregister();
});

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const GRANT_TOKEN = "fake-grant-token-0001";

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

// ---- the fake backend: personas, chat stream, speech-token and TTS functions, all behind one fetch ----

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

type TtsCall = { text: string; headers: Headers; index: number };

function createBackend(personas: BbffPersona[] = []) {
  const backend = {
    chats: [] as ChatCall[],
    sttRequests: [] as Headers[],
    tts: [] as TtsCall[],
    unexpected: [] as string[],
    chatStatus: 200,
    sttHandler: (): Response => json({ token: GRANT_TOKEN, expiresAt: 1_800_000_030_000 }),
    ttsHandler: (call: TtsCall): Response => wav(call.index),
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
    if (url === `${BASE}/functions/v1/bbff-stt-token`) {
      backend.sttRequests.push(headers);
      return backend.sttHandler();
    }
    if (url === `${BASE}/functions/v1/bbff-tts`) {
      if (init?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      const call = { text: JSON.parse(String(init?.body)).text as string, headers, index: backend.tts.length };
      backend.tts.push(call);
      return backend.ttsHandler(call);
    }
    backend.unexpected.push(url);
    return new Response("", { status: 500 });
  }) as typeof fetch;
  return backend;
}

// ---- rendering helpers ----

const originalFetch = globalThis.fetch;
let container: HTMLDivElement;
let root: Root;
let unmounted: boolean;
let restoreFakes: () => void;

beforeEach(() => {
  restoreFakes = installVoiceFakes();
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

function setValue(el: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function choosePersona(value: string) {
  const picker = byTestId("bbff-persona-picker") as HTMLSelectElement;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(picker, value);
  picker.dispatchEvent(new Event("change", { bubbles: true }));
}

type MountOptions = { session?: SupabaseSession | null; personas?: BbffPersona[]; lastPersona?: string };

async function mount(options: MountOptions = {}) {
  const backend = createBackend(options.personas ?? []);
  const store = createBbffChatStore({ storage: memoryStorage() });
  if (options.lastPersona) store.setLastPersona(options.lastPersona);
  const session = options.session === undefined ? sessionFor("user-a", "token-a") : options.session;
  const tokens = fakeProvider(session);
  await act(async () => {
    root.render(<BbffChatPage chatOptions={{ store, tokenProvider: tokens.provider }} />);
  });
  await settle();
  return { backend, store, tokens };
}

/** Clicks the microphone button and opens the fake speech socket. */
async function startVoice() {
  await act(async () => {
    micButton()!.click();
  });
  await settle();
  const ws = FakeWebSocket.instances[0];
  expect(ws).toBeDefined();
  await act(async () => {
    ws!.open();
  });
  await settle();
  return ws!;
}

async function say(ws: FakeWebSocket, text: string) {
  await act(async () => {
    ws.receive({ type: "Results", is_final: true, speech_final: true, channel: { alternatives: [{ transcript: text }] } });
  });
  await settle();
}

async function hear(ws: FakeWebSocket, message: unknown) {
  await act(async () => {
    ws.receive(message);
  });
  await settle();
}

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

/** The audio context the page made first (in the click) plays the assistant; the one made later listens. */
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
    expect(backend.sttRequests).toHaveLength(0);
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
    expect(backend.sttRequests).toHaveLength(0);
    expect(mic.calls).toHaveLength(0);
  });

  test("start: the speech token is fetched with the user's token, the microphone is asked for, the worklet loads from next to index.html, and the overlay says listening", async () => {
    const { backend } = await mount();
    await act(async () => {
      micButton()!.click();
    });
    expect(overlayOpen()).toBe(true);
    expect(modeText()).toBe(t("bbff_voice.mode_starting"));
    await settle();
    expect(backend.sttRequests).toHaveLength(1);
    expect(backend.sttRequests[0]!.Authorization).toBe("Bearer token-a");
    expect(backend.sttRequests[0]!.apikey).toBe("fake-anon-key");
    expect(mic.calls).toHaveLength(1);

    const ws = FakeWebSocket.instances[0]!;
    expect(ws.protocols).toEqual(["bearer", GRANT_TOKEN]);
    expect(ws.url).toContain("wss://api.deepgram.com/v1/listen");
    // Worklet path: this is the URL the packaged app would load.
    expect(micContext().modulesLoaded).toEqual([WORKLET_URL]);
    expect(FakeAudioWorkletNode.instances).toHaveLength(1);
    expect(micContext().processors).toHaveLength(0);

    await act(async () => {
      ws.open();
    });
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
    expect(byTestId("bbff-voice-interim")?.textContent).toBe(t("bbff_voice.prompt"));
  });

  test("worklet frames reach the socket", async () => {
    await mount();
    const ws = await startVoice();
    await act(async () => {
      FakeAudioWorkletNode.instances[0]!.post(new ArrayBuffer(640));
    });
    expect(ws.frames).toHaveLength(1);
    expect(ws.frames[0]!.byteLength).toBe(640);
  });

  test("when the worklet cannot load, the fallback carries a whole turn: audio frames go out and the utterance reaches the chat", async () => {
    FakeAudioContext.worklet = "reject";
    const { backend } = await mount();
    const ws = await startVoice();
    expect(FakeAudioWorkletNode.instances).toHaveLength(0);
    expect(micContext().processors).toHaveLength(1);
    await act(async () => {
      micContext().processors[0]!.feed(new Float32Array(4800).fill(0.25));
    });
    expect(ws.frames.length).toBeGreaterThanOrEqual(4);
    expect(ws.frames.every((frame) => frame.byteLength === 640)).toBe(true);
    await say(ws, "hello from the fallback");
    expect(backend.chats).toHaveLength(1);
    expect(backend.chats[0]!.body.message).toBe("hello from the fallback");
  });

  test("the overlay shows the words as they are heard, and lights the microphone meter while the service hears speech", async () => {
    await mount();
    const ws = await startVoice();
    expect(byTestId("bbff-voice-mic-level")?.getAttribute("data-active")).toBe("false");
    await hear(ws, { type: "SpeechStarted" });
    expect(byTestId("bbff-voice-mic-level")?.getAttribute("data-active")).toBe("true");
    expect(modeText()).toBe(t("bbff_voice.mode_hearing"));
    await hear(ws, { type: "Results", is_final: false, channel: { alternatives: [{ transcript: "what is the" }] } });
    expect(byTestId("bbff-voice-interim")?.textContent).toBe("what is the");
    await hear(ws, { type: "Results", is_final: true, channel: { alternatives: [{ transcript: "what is the weather" }] } });
    expect(byTestId("bbff-voice-interim")?.textContent).toBe("what is the weather");
    await hear(ws, { type: "UtteranceEnd" });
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
      expect(ws.texts).toContain(JSON.stringify({ type: "CloseStream" }));
      expect(micButton()!.disabled).toBe(false);
      mic.reset();
      FakeAudioContext.instances = [];
    }
  });
});

describe("a spoken turn", () => {
  test("one utterance becomes exactly one chat request, shown and stored like a typed message", async () => {
    const { backend, store } = await mount({ personas: [persona(ID_A, "Coach")], lastPersona: ID_A });
    const ws = await startVoice();
    await say(ws, "How tall is Everest?");
    await settle(40);
    expect(backend.chats).toHaveLength(1);
    const call = backend.chats[0]!;
    expect(call.body).toEqual({ message: "How tall is Everest?", sessionId: store.listChats()[0]!.id, bbffId: ID_A });
    expect(call.headers.Authorization).toBe("Bearer token-a");
    expect(modeText()).toBe(t("bbff_voice.mode_thinking"));

    await chatPush(call, "About 8,849 metres.");
    await chatEnd(call);
    expect(stored(store)).toEqual([
      ["user", "How tall is Everest?"],
      ["assistant", "About 8,849 metres."],
    ]);
    expect(container.textContent).toContain("How tall is Everest?");
    expect(container.textContent).toContain("About 8,849 metres.");
  });

  test("the reply is spoken sentence by sentence, in order, and the overlay shows speaking until the last sound ends", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    await say(ws, "greet me");
    const call = backend.chats[0]!;
    await chatPush(call, "Hello there. How are", " you today? Fi");
    expect(backend.tts.map((c) => c.text)).toEqual(["Hello there.", "How are you today?"]);
    expect(backend.tts[0]!.headers.Authorization).toBe("Bearer token-a");
    await chatPush(call, "ne.");
    await chatEnd(call);
    expect(backend.tts.map((c) => c.text)).toEqual(["Hello there.", "How are you today?", "Fine."]);

    const sources = speakerContext().bufferSources;
    expect(sources.map((s) => s.buffer.id)).toEqual([0, 1, 2]);
    // Scheduled one after the other, not on top of each other.
    const starts = sources.map((s) => s.startedAt!);
    expect(starts[1]!).toBeGreaterThanOrEqual(starts[0]! + 2);
    expect(starts[2]!).toBeGreaterThanOrEqual(starts[1]! + 2);
    expect(modeText()).toBe(t("bbff_voice.mode_speaking"));

    await act(async () => {
      for (const source of sources) source.end();
    });
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
  });

  test("barge-in: speaking while the assistant is audible silences it and stops the reply; the next utterance is sent normally", async () => {
    const { backend, store } = await mount();
    const ws = await startVoice();
    await say(ws, "tell me a story");
    const first = backend.chats[0]!;
    await chatPush(first, "Once upon a time. There was");
    expect(backend.tts.map((c) => c.text)).toEqual(["Once upon a time."]);
    expect(modeText()).toBe(t("bbff_voice.mode_speaking"));

    await hear(ws, { type: "SpeechStarted" });
    expect(speakerContext().bufferSources[0]!.stopped).toBe(true);
    expect(first.signal?.aborted).toBe(true);
    // The rest of the old reply is never requested.
    await chatPush(first, " a dragon. And more.");
    expect(backend.tts).toHaveLength(1);
    expect(modeText()).not.toBe(t("bbff_voice.mode_speaking"));

    await say(ws, "something shorter please");
    expect(backend.chats).toHaveLength(2);
    expect(backend.chats[1]!.body.message).toBe("something shorter please");
    await chatPush(backend.chats[1]!, "Sure thing.");
    await chatEnd(backend.chats[1]!);
    expect(backend.tts.map((c) => c.text)).toEqual(["Once upon a time.", "Sure thing."]);
    // The interrupted reply is kept once, not twice.
    expect(stored(store)).toEqual([
      ["user", "tell me a story"],
      ["assistant", "Once upon a time. There was"],
      ["user", "something shorter please"],
      ["assistant", "Sure thing."],
    ]);
  });

  test("no barge-in when nothing is audible: speech start while the assistant is still thinking leaves the reply running", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    await say(ws, "a long question");
    const call = backend.chats[0]!;
    expect(modeText()).toBe(t("bbff_voice.mode_thinking"));
    await hear(ws, { type: "SpeechStarted" });
    expect(call.signal?.aborted).toBe(false);
    expect(backend.chats).toHaveLength(1);
    await chatPush(call, "It is fine. Really.");
    await chatEnd(call);
    expect(backend.tts.map((c) => c.text)).toEqual(["It is fine.", "Really."]);
  });

  test("a finished utterance during a streaming reply stops that reply and is sent once the chat has settled", async () => {
    const { backend, store } = await mount();
    const ws = await startVoice();
    await say(ws, "first question");
    const first = backend.chats[0]!;
    await chatPush(first, "Part one. Part");
    expect(modeText()).toBe(t("bbff_voice.mode_speaking"));

    await say(ws, "actually a different question");
    await settle(40);
    expect(first.signal?.aborted).toBe(true);
    expect(speakerContext().bufferSources[0]!.stopped).toBe(true);
    expect(backend.chats).toHaveLength(2);
    expect(backend.chats[1]!.body.message).toBe("actually a different question");
    await chatPush(backend.chats[1]!, "Ok.");
    await chatEnd(backend.chats[1]!);
    expect(stored(store)).toEqual([
      ["user", "first question"],
      ["assistant", "Part one. Part"],
      ["user", "actually a different question"],
      ["assistant", "Ok."],
    ]);
  });

  test("sleep phrases end voice; the same words inside a longer sentence are just sent", async () => {
    const { backend } = await mount();
    let ws = await startVoice();
    await say(ws, "stop the timer please");
    expect(overlayOpen()).toBe(true);
    expect(backend.chats).toHaveLength(1);
    await chatEnd(backend.chats[0]!);
    await say(ws, "Don't stop.");
    expect(overlayOpen()).toBe(true);
    expect(backend.chats).toHaveLength(2);
    await chatEnd(backend.chats[1]!);

    await say(ws, "Goodbye!");
    expectEverythingReleased(ws);
    expect(backend.chats).toHaveLength(2);

    // And again from a fresh start: a new session works after an exit.
    FakeWebSocket.instances = [];
    mic.reset();
    FakeAudioContext.instances = [];
    ws = await startVoice();
    await say(ws, "that's all");
    expectEverythingReleased(ws);
    expect(backend.chats).toHaveLength(2);
  });

  test("a new session after an exit starts clean and speaks again", async () => {
    const { backend } = await mount();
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
    await chatPush(backend.chats[0]!, "Welcome back.");
    await chatEnd(backend.chats[0]!);
    expect(backend.tts.map((c) => c.text)).toEqual(["Welcome back."]);
    expect(speakerContext().bufferSources).toHaveLength(1);
  });
});

describe("isSleepPhrase", () => {
  test("matches the whole utterance only", () => {
    for (const phrase of ["stop", "Stop.", " go  to sleep ", "Goodbye!", "bye", "That's all", "that\u2019s all", "thats all", "never mind", "nevermind", "exit voice", "pause", "Stop listening."]) {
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
    expect(backend.chats[0]!.headers.Authorization).toBe("Bearer token-a-refreshed");
    await chatPush(backend.chats[0]!, "Yes.");
    await chatEnd(backend.chats[0]!);
    expect(backend.tts[0]!.headers.Authorization).toBe("Bearer token-a-refreshed");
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
    backend.sttHandler = () => json({ error: "voice_not_configured", message: "internal detail" }, 503);
    await act(async () => {
      micButton()!.click();
    });
    await settle();
    expect(noticeText()).toBe("Voice isn't set up yet.");
    expect(container.textContent).not.toContain("internal detail");
    expect(mic.calls).toHaveLength(0);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(modeText()).toBe(t("bbff_voice.mode_idle"));

    backend.sttHandler = () => json({ token: GRANT_TOKEN, expiresAt: 1_800_000_030_000 });
    const retry = byTestId("bbff-voice-notice")!.querySelector("button") as HTMLButtonElement;
    expect(retry.textContent).toBe(t("bbff_voice.retry"));
    await act(async () => {
      retry.click();
    });
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(1);
    await act(async () => {
      FakeWebSocket.instances[0]!.open();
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

  test("the speech connection dropping shows a notice; Try again opens a new one", async () => {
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
    });
    expect(byTestId("bbff-voice-notice")).toBeNull();
  });

  test("speech limit (429): the notice appears, the written reply stays on screen, listening continues, and the next reply is spoken again", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    backend.ttsHandler = () => json({ error: "rate_limited", message: "x" }, 429, { "Retry-After": "30" });
    await say(ws, "question one");
    await chatPush(backend.chats[0]!, "Written answer one. More of it.");
    await chatEnd(backend.chats[0]!);
    expect(noticeText()).toBe(t("bbff_voice.error_rate_limited"));
    expect(container.textContent).toContain("Written answer one. More of it.");
    expect(overlayOpen()).toBe(true);
    expect(modeText()).toBe(t("bbff_voice.mode_listening"));
    expect(backend.tts).toHaveLength(1);

    backend.ttsHandler = (call) => wav(call.index);
    await say(ws, "question two");
    await chatPush(backend.chats[1]!, "Answer two.");
    await chatEnd(backend.chats[1]!);
    expect(byTestId("bbff-voice-notice")).toBeNull();
    expect(backend.tts.map((c) => c.text)).toEqual(["Written answer one.", "Answer two."]);
    expect(speakerContext().bufferSources).toHaveLength(1);
  });

  test("daily limit: the notice stays, and no more speech is requested for the rest of the session", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    backend.ttsHandler = () => json({ error: "daily_limit_reached", message: "x" }, 429, { "Retry-After": "3600" });
    await say(ws, "question one");
    await chatPush(backend.chats[0]!, "Answer one.");
    await chatEnd(backend.chats[0]!);
    expect(noticeText()).toBe(t("bbff_voice.error_daily_limit"));
    await say(ws, "question two");
    await chatPush(backend.chats[1]!, "Answer two. And more.");
    await chatEnd(backend.chats[1]!);
    expect(backend.tts).toHaveLength(1);
    expect(noticeText()).toBe(t("bbff_voice.error_daily_limit"));
    expect(container.textContent).toContain("Answer two. And more.");
  });

  test("a chat error shows in the overlay as well as on the page", async () => {
    const { backend } = await mount();
    const ws = await startVoice();
    backend.chatStatus = 500;
    await say(ws, "this will fail");
    const pageLine = byTestId("bbff-error-line")?.querySelector("span")?.textContent;
    expect(pageLine).toBeTruthy();
    expect(noticeText()).toBe(pageLine ?? null);
    expect(overlayOpen()).toBe(true);
  });
});

describe("privacy: what was said and heard never leaves the screen", () => {
  const SECRETS = ["PRIVTRANSCRIPT-4711", "PRIVREPLY-9182", "PRIVGRANT-5521", "PRIVUSER-7743"];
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
      backend.sttHandler = () => json({ token: "PRIVGRANT-5521", expiresAt: 1_800_000_030_000 });
      const ws = await startVoice();
      expect(ws.protocols).toEqual(["bearer", "PRIVGRANT-5521"]);
      await say(ws, "PRIVTRANSCRIPT-4711 tell me");
      await chatPush(backend.chats[0]!, "PRIVREPLY-9182 is the answer. Second.");
      await chatEnd(backend.chats[0]!);
      expect(backend.tts[0]!.text).toBe("PRIVREPLY-9182 is the answer.");

      // Failure paths: speech failing, chat failing, the socket dropping, an unparseable message.
      backend.ttsHandler = () => json({ error: "upstream_error", message: "PRIVREPLY-9182 PRIVGRANT-5521" }, 502);
      await say(ws, "PRIVTRANSCRIPT-4711 again");
      await chatPush(backend.chats[1]!, "PRIVREPLY-9182 once more.");
      await chatEnd(backend.chats[1]!);
      await act(async () => {
        ws.receive("{ PRIVTRANSCRIPT-4711 not json");
        ws.serverClose(1011);
      });
      await settle();
      mic.rejectWith = "NotAllowedError";
      await act(async () => {
        (byTestId("bbff-voice-notice")!.querySelector("button") as HTMLButtonElement).click();
      });
      await settle();
      const text = container.textContent ?? "";
      expect(text).not.toContain("PRIVGRANT-5521");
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
