/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UIMessage } from "ai";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createBbffChatStore } from "../src/app/lib/bbff-chat-store";
import { bbffChatSync } from "../src/app/lib/bbff-chat-sync";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import { useBbffChat, type UseBbffChatResult } from "../src/react-app/domains/bbff-chat/use-bbff-chat";
import {
  focusedHarnessPort,
  harnessTurnResult,
  harnessWaitPrompt,
  useChatVoiceTarget,
  useHarnessVoicePort,
  useHarnessVoiceTarget,
  type VoiceTarget,
  type VoiceTargetEvent,
} from "../src/react-app/domains/bbff-voice/voice-targets";

const registered = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registered) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
Object.defineProperty(window, "__HARNESS_ELECTRON__", {
  configurable: true,
  value: { meta: { distribution: { supabaseUrl: "https://example.test", supabaseAnonKey: "fake-key" } } },
});
afterAll(async () => {
  if (registered) await GlobalRegistrator.unregister();
});

const tick = (ms = 15) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

function mockStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

const tokenProvider: AccessTokenProvider = {
  getToken: async () => "test-token",
  getSession: async () => null,
  setSession: async () => {},
  signOut: async () => {},
  subscribe: () => () => {},
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe("chat voice target", () => {
  const originalFetch = globalThis.fetch;
  const originalSync = bbffChatSync.syncChat;
  const originalPull = bbffChatSync.pull;
  let calls: { body: string; signal?: AbortSignal }[] = [];
  let syncs: string[] = [];
  let status = 200;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const encoder = new TextEncoder();
  const item = (content: string) => controller?.enqueue(encoder.encode(`${JSON.stringify({ type: "item", content })}\n`));
  const finish = () => {
    controller?.enqueue(encoder.encode('{"type":"end"}\n'));
    controller?.close();
  };

  beforeEach(() => {
    calls = [];
    syncs = [];
    status = 200;
    bbffChatSync.pull = async () => {};
    bbffChatSync.syncChat = async (chatId: string) => { syncs.push(chatId); };
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ body: String(init?.body), signal: init?.signal ?? undefined });
      if (status !== 200) return new Response("{}", { status });
      return new Response(new ReadableStream<Uint8Array>({ start(c) { controller = c; } }), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    bbffChatSync.syncChat = originalSync;
    bbffChatSync.pull = originalPull;
  });

  async function mountChat() {
    const store = createBbffChatStore({ storage: mockStorage() });
    const out = {} as { chat: UseBbffChatResult; target: VoiceTarget; events: VoiceTargetEvent[] };
    out.events = [];
    function Probe() {
      out.chat = useBbffChat({ store, tokenProvider });
      out.target = useChatVoiceTarget(out.chat);
      return null;
    }
    await act(async () => { root.render(<Probe />); });
    out.target.subscribe((event) => out.events.push(event));
    return { store, out };
  }

  test("chat target: run sends the request through the BBFF chat path, stores no second user line, and reports done with the full reply", async () => {
    const { store, out } = await mountChat();
    let started = "";
    await act(async () => { started = out.target.run("what is on my calendar"); });
    await tick();
    expect(started).toBe("started");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toContain("what is on my calendar");
    await act(async () => { item("Two "); item("meetings."); finish(); });
    await tick();
    expect(out.events).toEqual([{ type: "done", text: "Two meetings." }]);
    const chatId = out.chat.currentChatId as string;
    expect(store.getChat(chatId)?.messages.map((message) => message.role)).toEqual(["assistant"]);
    expect(out.target.busy).toBe(false);
  });

  test("chat target: a second run while a reply streams answers busy and sends nothing", async () => {
    const { out } = await mountChat();
    await act(async () => { out.target.run("first"); });
    await tick();
    expect(out.target.busy).toBe(true);
    let second = "";
    await act(async () => { second = out.target.run("second"); });
    await tick();
    expect(second).toBe("busy");
    expect(calls).toHaveLength(1);
    await act(async () => { finish(); });
    await tick();
  });

  test("chat target: a stopped or failed reply reports failed with a fixed reason and no text", async () => {
    const { out } = await mountChat();
    await act(async () => { out.target.run("one"); });
    await tick();
    await act(async () => { item("partial"); });
    await tick();
    await act(async () => { out.target.release(); });
    await tick();
    expect(out.events).toEqual([{ type: "failed", reason: "stopped" }]);

    out.events.length = 0;
    status = 500;
    await act(async () => { out.target.run("two"); });
    await tick(40);
    expect(out.events).toEqual([{ type: "failed", reason: "error" }]);
    expect(out.target.busy).toBe(false);
  });

  test("chat target: record stores a spoken line in the open chat (creating it when none is open), syncs it, and waits until a streaming reply has finished", async () => {
    const { store, out } = await mountChat();
    expect(out.chat.currentChatId).toBeNull();
    await act(async () => { out.target.record?.("user", "hello there"); });
    const chatId = out.chat.currentChatId as string;
    expect(chatId).toBeTruthy();
    expect(store.getChat(chatId)?.messages.map((message) => [message.role, message.content])).toEqual([["user", "hello there"]]);
    expect(syncs).toContain(chatId);
    expect(out.chat.messages.map((message) => message.content)).toEqual(["hello there"]);

    await act(async () => { out.target.run("ask"); });
    await tick();
    await act(async () => { out.target.record?.("assistant", "one moment"); });
    expect(store.getChat(chatId)?.messages.map((message) => message.content)).toEqual(["hello there"]);
    await act(async () => { item("Answer."); finish(); });
    await tick();
    expect(store.getChat(chatId)?.messages.map((message) => message.content)).toEqual(["hello there", "Answer.", "one moment"]);
    expect(out.chat.messages.map((message) => message.content)).toEqual(["hello there", "Answer.", "one moment"]);
  });

  test("chat target: release stops a streaming reply", async () => {
    const { out } = await mountChat();
    await act(async () => { out.target.run("long one"); });
    await tick();
    expect(out.chat.streaming).toBe(true);
    await act(async () => { out.target.release(); });
    await tick();
    expect(out.chat.streaming).toBe(false);
    expect(calls[0]?.signal?.aborted).toBe(true);
  });
});

const user = (id: string, text: string) => ({ id, role: "user", parts: [{ type: "text", text }] }) as UIMessage;
const assistant = (id: string, parts: unknown[]) => ({ id, role: "assistant", parts }) as UIMessage;

describe("harness result and wait prompt", () => {
  test("harnessTurnResult: the assistant text after the last user message; tools and reasoning are skipped; null without text", () => {
    const messages = [
      user("u1", "old"),
      assistant("a1", [{ type: "text", text: "old answer" }]),
      user("u2", "new"),
      assistant("a2", [
        { type: "reasoning", text: "thinking" },
        { type: "dynamic-tool", toolName: "bash", toolCallId: "c", state: "output-available", input: {}, output: "tool output" },
        { type: "text", text: "Done: 3 files changed." },
      ]),
    ];
    expect(harnessTurnResult(messages)).toBe("Done: 3 files changed.");
    expect(harnessTurnResult([...messages.slice(0, 3), assistant("a3", [{ type: "reasoning", text: "x" }])])).toBeNull();
    expect(harnessTurnResult(messages.slice(0, 3))).toBeNull();
    expect(harnessTurnResult([])).toBeNull();
  });

  test("harnessWaitPrompt: one short line for an approval or a question, never the tool's arguments or file patterns", () => {
    const permission = { id: "p1", permission: "bash", patterns: ["secret/**"], metadata: { command: "rm -rf x" } } as never;
    const approval = harnessWaitPrompt(permission, null);
    expect(approval).toBe("The task needs your approval to use bash");
    expect(approval).not.toContain("secret");
    expect(approval).not.toContain("rm -rf");
    const question = { id: "q1", sessionID: "s", questions: [{ header: "Pick a database", question: "Which one?", options: [] }] } as never;
    expect(harnessWaitPrompt(null, question)).toBe("Pick a database");
    const long = { id: "q2", sessionID: "s", questions: [{ header: "", question: "x".repeat(400), options: [] }] } as never;
    expect(harnessWaitPrompt(null, long).length).toBeLessThanOrEqual(160);
  });
});

describe("harness voice port and target", () => {
  type PortProps = Parameters<typeof useHarnessVoicePort>[0];
  const base = (over: Partial<PortProps> = {}): PortProps => ({
    enabled: true,
    sessionId: "s1",
    busy: false,
    messages: [],
    admission: "settled",
    permission: null,
    question: null,
    send: () => {},
    queue: () => {},
    ...over,
  });
  function Port(props: PortProps) {
    useHarnessVoicePort(props);
    return null;
  }
  function Target(props: { out: { target?: VoiceTarget }; createTask?: (text: string) => void; available?: boolean }) {
    props.out.target = useHarnessVoiceTarget({ available: props.available ?? true, createTask: props.createTask ?? (() => {}) });
    return null;
  }
  const render = (ui: React.ReactNode) => act(async () => { root.render(ui); });

  test("harness port: only the focused BBFF session publishes; the port goes away when it unmounts or loses focus", async () => {
    await render(<Port {...base({ enabled: false })} />);
    expect(focusedHarnessPort()).toBeNull();
    await render(<Port {...base()} />);
    expect(focusedHarnessPort()?.sessionId).toBe("s1");
    await render(<Port {...base({ enabled: false })} />);
    expect(focusedHarnessPort()).toBeNull();
    await render(<Port {...base({ sessionId: "s2" })} />);
    expect(focusedHarnessPort()?.sessionId).toBe("s2");
    await act(async () => { root.unmount(); });
    expect(focusedHarnessPort()).toBeNull();
    root = createRoot(host);
  });

  test("harness target: run goes to the focused idle session's send, and the surface wires send to handleSend with a fresh composer state", async () => {
    const sent: string[] = [];
    const out: { target?: VoiceTarget } = {};
    await render(<><Target out={out} /><Port {...base({ send: (text) => { sent.push(text); } })} /></>);
    expect(out.target?.run("fix the bug")).toBe("started");
    expect(sent).toEqual(["fix the bug"]);
    const source = readFileSync(join(import.meta.dir, "..", "src", "react-app", "domains", "session", "surface", "session-surface.tsx"), "utf8");
    expect(source).toContain("handleSend({ draft: text, attachments: [], mentions: {}, pasteParts: [], revertMessageId: null })");
    expect(source).toContain("useHarnessVoicePort(");
  });

  test("harness target: run while that session is busy is queued as a follow-up, never steered and never stops the run", async () => {
    const sent: string[] = [];
    const queued: string[] = [];
    const out: { target?: VoiceTarget } = {};
    await render(<><Target out={out} /><Port {...base({ busy: true, send: (text) => { sent.push(text); }, queue: (text) => { queued.push(text); } })} /></>);
    expect(out.target?.busy).toBe(true);
    expect(out.target?.run("also add tests")).toBe("queued");
    expect(queued).toEqual(["also add tests"]);
    expect(sent).toEqual([]);
    out.target?.release();
    expect(queued).toEqual(["also add tests"]);
  });

  test("harness target: with no session open, run creates a task with the text and reports done when that new session finishes", async () => {
    const created: string[] = [];
    const events: VoiceTargetEvent[] = [];
    const out: { target?: VoiceTarget } = {};
    await render(<Target out={out} createTask={(text) => { created.push(text); }} />);
    out.target?.subscribe((event) => events.push(event));
    expect(out.target?.run("build a landing page")).toBe("started");
    expect(created).toEqual(["build a landing page"]);
    expect(out.target?.run("again")).toBe("busy");
    await render(<><Target out={out} createTask={() => {}} /><Port {...base({ sessionId: "new", busy: true })} /></>);
    expect(events).toEqual([]);
    const messages = [user("u", "build a landing page"), assistant("a", [{ type: "text", text: "The page is ready." }])];
    await render(<><Target out={out} createTask={() => {}} /><Port {...base({ sessionId: "new", busy: false, messages })} /></>);
    expect(events).toEqual([{ type: "done", text: "The page is ready." }]);
  });

  test("harness target: an approval or question reports needs_user, the finish later reports done, and switching session reports session_closed while the task keeps running", async () => {
    const events: VoiceTargetEvent[] = [];
    const out: { target?: VoiceTarget } = {};
    const ui = (over: Partial<PortProps>) => <><Target out={out} /><Port {...base(over)} /></>;
    await render(ui({}));
    out.target?.subscribe((event) => events.push(event));
    out.target?.run("deploy it");
    await render(ui({ busy: true }));
    const permission = { id: "p1", permission: "bash", patterns: ["secret/**"], metadata: {} } as never;
    await render(ui({ busy: true, permission }));
    expect(events).toEqual([{ type: "needs_user", prompt: "The task needs your approval to use bash" }]);
    await render(ui({ busy: true }));
    const messages = [user("u", "deploy it"), assistant("a", [{ type: "text", text: "Deployed." }])];
    await render(ui({ busy: false, messages }));
    expect(events.at(-1)).toEqual({ type: "done", text: "Deployed." });

    events.length = 0;
    out.target?.run("next");
    await render(ui({ busy: true }));
    await render(<><Target out={out} /><Port {...base({ sessionId: "other", busy: true })} /></>);
    expect(events).toEqual([{ type: "failed", reason: "session_closed" }]);
  });
});
