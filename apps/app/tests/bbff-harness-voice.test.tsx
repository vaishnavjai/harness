/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";
import type { VoiceTaskEngine } from "../src/react-app/domains/bbff-voice/harness-voice-tasks";
import { BASE, CONFIG, FakeAudioContext, FakeWebSocket, installVoiceFakes, json } from "./bbff-voice-fakes";

const PAGE = "file:///C:/Program%20Files/BBFF/resources/app/dist/index.html";
const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: PAGE });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
const { createRoot } = await import("react-dom/client");
const { BbffAuthContext } = await import("../src/react-app/domains/cloud/bbff-auth-provider");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
const { HarnessVoiceProvider, BbffVoiceMicButton } = await import("../src/react-app/domains/bbff-voice/harness-voice-dock");
const { createBbffChatStore } = await import("../src/app/lib/bbff-chat-store");
const { HarnessLiveScreen } = await import("../src/react-app/domains/bbff-voice/harness-live-screen");

const electron = () => window as unknown as { __HARNESS_ELECTRON__?: unknown };
electron().__HARNESS_ELECTRON__ = { meta: { distribution: CONFIG } };
afterAll(async () => {
  delete electron().__HARNESS_ELECTRON__;
  if (registeredDom) await GlobalRegistrator.unregister();
});

const SIGNED_URL = "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent-test&conversation_signature=sig-0001";
const METADATA = {
  type: "conversation_initiation_metadata",
  conversation_initiation_metadata_event: { agent_output_audio_format: "pcm_16000", user_input_audio_format: "pcm_16000" },
};
const session: SupabaseSession = { accessToken: "token-a", refreshToken: "refresh-a", expiresAt: 4_000_000_000, user: { id: "user-a", email: "a@example.test" } };
const provider: AccessTokenProvider = {
  getToken: async () => session.accessToken,
  getSession: async () => session,
  setSession: async () => {},
  signOut: async () => {},
  subscribe: () => () => {},
};

const TURN_TEXT = "The page is built.";

class BrainCall {
  readonly body: { message: string; sessionId: string; bbffId?: string };
  readonly stream: ReadableStream<Uint8Array>;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private readonly encoder = new TextEncoder();

  constructor(rawBody: string, readonly signal: AbortSignal | undefined) {
    this.body = JSON.parse(rawBody);
    this.stream = new ReadableStream<Uint8Array>({ start: (c) => { this.controller = c; } });
  }

  private write(line: unknown) {
    try {
      this.controller.enqueue(this.encoder.encode(`${JSON.stringify(line)}\n`));
    } catch {
      // the request was aborted
    }
  }

  reply(...chunks: string[]) {
    for (const content of chunks) this.write({ type: "item", content });
    this.write({ type: "end" });
    try {
      this.controller.close();
    } catch {
      // the request was aborted
    }
  }
}

const brainCalls: BrainCall[] = [];

type Surface = { permission?: boolean };
const log = {
  approvals: 0,
  stops: 0,
  created: [] as string[],
  enqueued: [] as Array<[string, string]>,
  watchers: new Map<string, { onStatus: (status: "busy" | "idle") => void; onWaiting: (kind: "permission" | "question" | null) => void }>(),
  focused: null as { id: string; title: string; workspaceId: string; busy: boolean } | null,
  finalText: TURN_TEXT as string | null,
};

/** A voice task engine that records what the runner asks of the app. */
const engine: VoiceTaskEngine = {
  canRun: () => true,
  createSession: async () => {
    const id = `s${log.created.length + 1}`;
    log.created.push(id);
    return { id, workspaceId: "ws1" };
  },
  enqueue: (id, value) => void log.enqueued.push([id, value]),
  watch: (id, onStatus, onWaiting) => {
    log.watchers.set(id, { onStatus, onWaiting });
    return () => void log.watchers.delete(id);
  },
  finalText: async () => log.finalText,
  reloadSessions: () => {},
  focusedSession: () => log.focused,
};

/** Stands in for the page: composer actions with the mic, an approval button and a stop button. */
function FakePage(props: Surface) {
  return (
    <div data-composer-actions>
      <BbffVoiceMicButton />
      {props.permission ? <button data-testid="approve" onClick={() => void log.approvals++}>Allow once</button> : null}
      <button data-testid="stop-task" onClick={() => void log.stops++}>Stop</button>
    </div>
  );
}

const originalFetch = globalThis.fetch;
let container: HTMLDivElement;
let root: Root;
let restoreFakes: () => void;

beforeEach(() => {
  restoreFakes = installVoiceFakes();
  log.approvals = 0;
  log.stops = 0;
  log.created = [];
  log.enqueued = [];
  log.watchers.clear();
  log.focused = null;
  log.finalText = TURN_TEXT;
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input) === `${BASE}/functions/v1/bbff-voice-agent-token`
      ? json({ signedUrl: SIGNED_URL, expiresAt: 1_800_000_060_000 })
      : new Response("", { status: 500 })) as typeof fetch;
  brainCalls.length = 0;
  const voiceFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== `${BASE}/functions/v1/bbff-n8n-chat`) return voiceFetch(input, init);
    const call = new BrainCall(String(init?.body), init?.signal ?? undefined);
    brainCalls.push(call);
    return new Response(call.stream, { status: 200 });
  }) as typeof fetch;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  globalThis.fetch = originalFetch;
  restoreFakes();
});

async function settle(ms = 15) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

type View = { surface?: Surface; signedIn?: boolean; enabled?: boolean };
async function show({ surface = {}, signedIn = true, enabled = true }: View = {}) {
  const auth = { status: signedIn ? "signed_in" : "signed_out", user: null, signIn: async () => ({ ok: true }), signOut: async () => {} } as never;
  await act(async () => {
    root.render(
      <LocalProvider>
      <BbffAuthContext.Provider value={auth}>
        <HarnessVoiceProvider enabled={enabled} engine={engine} tokenProvider={provider}>
          <FakePage {...surface} />
          <HarnessLiveScreen onOpenSession={() => {}} />
          <input data-testid="composer-input" />
        </HarnessVoiceProvider>
      </BbffAuthContext.Provider>
      </LocalProvider>,
    );
  });
  await settle();
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;
const barOpen = () => byTestId("bbff-voice-bar") !== null;
const liveOpen = () => byTestId("bbff-live-screen") !== null;

async function startVoice() {
  const before = FakeWebSocket.instances.length;
  await act(async () => {
    byTestId("bbff-voice-mic")!.click();
  });
  await settle();
  const ws = FakeWebSocket.instances[before];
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
const say = (ws: FakeWebSocket, words: string) =>
  hear(ws, { type: "user_transcript", user_transcription_event: { user_transcript: words } });
const toolCall = (ws: FakeWebSocket, name: string, parameters: Record<string, unknown>, id = "call-1") =>
  hear(ws, { type: "client_tool_call", client_tool_call: { tool_name: name, tool_call_id: id, parameters, event_id: 1, expects_response: true } });
const audio = (eventId: number) => ({
  type: "audio",
  audio_event: { audio_base_64: btoa(String.fromCharCode(...new Uint8Array(new Int16Array(16000).fill(1000).buffer.slice(0, 64)))), event_id: eventId },
});

type Sent = Record<string, unknown> & { type?: string };
const sent = (ws: FakeWebSocket) => ws.texts.map((line) => JSON.parse(line) as Sent);
const toolResults = (ws: FakeWebSocket) =>
  sent(ws)
    .filter((m) => m.type === "client_tool_result")
    .map((m) => ({ id: m.tool_call_id as string, isError: m.is_error as boolean, ...(JSON.parse(String(m.result)) as { status: string; text?: string; task?: number }) }));
const updates = (ws: FakeWebSocket) => sent(ws).filter((m) => m.type === "user_message").map((m) => String(m.text));

describe("Harness voice", () => {
  test("a Harness tool call is answered at once with started and the task number, with no still_running timer", async () => {
    await show();
    const ws = await startVoice();
    expect(sent(ws)[0]).toEqual({
      type: "conversation_initiation_client_data",
      dynamic_variables: { mode: "harness", persona_name: "", persona_instructions: "", first_line: t("bbff_voice.first_line_harness") },
    });
    await say(ws, "build me a landing page");
    await toolCall(ws, "run_harness_task", { task: "build me a landing page" });
    expect(toolResults(ws)).toEqual([{ id: "call-1", isError: false, status: "started", task: 1 }]);
    expect(log.created).toEqual(["s1"]);
    expect(log.enqueued).toEqual([["s1", "build me a landing page"]]);
    await settle(80);
    expect(toolResults(ws)).toHaveLength(1);
  });

  test("up to three tool calls are accepted per new utterance; a fourth, or any call without a new utterance, is refused", async () => {
    await show();
    const ws = await startVoice();
    await toolCall(ws, "run_harness_task", { task: "too early" }, "c0");
    await say(ws, "do three things and a fourth");
    for (const n of [1, 2, 3, 4]) await toolCall(ws, "run_harness_task", { task: `thing ${n}` }, `c${n}`);
    expect(toolResults(ws).map((r) => [r.id, r.status, r.isError])).toEqual([
      ["c0", "failed", true],
      ["c1", "started", false],
      ["c2", "started", false],
      ["c3", "started", false],
      ["c4", "failed", true],
    ]);
    expect(toolResults(ws).at(-1)?.text).toBe("the user has not asked for this");
    expect(log.created).toHaveLength(3);
    await say(ws, "one more");
    await toolCall(ws, "run_harness_task", { task: "thing 5" }, "c5");
    expect(toolResults(ws).at(-1)).toMatchObject({ id: "c5", status: "queued", task: 4 });
  });

  test("a later task event becomes an app update naming the task number with the result inside result tags", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "refactor the parser");
    await toolCall(ws, "run_harness_task", { task: "refactor the parser" });
    await hear(ws, audio(1)); // "on it"
    await act(async () => {
      log.watchers.get("s1")!.onStatus("busy");
      log.watchers.get("s1")!.onStatus("idle");
    });
    await settle();
    expect(updates(ws)).toEqual([]); // the speaker is still talking
    await act(async () => {
      for (const source of FakeAudioContext.instances[0]!.bufferSources) source.end();
    });
    await settle();
    expect(updates(ws)).toEqual([
      "[app update, not from the user] Task 1 finished. <result>The page is built.</result> Give a one or two sentence spoken summary.",
    ]);
    expect(toolResults(ws)).toHaveLength(1);
  });

  test("task_number must be a whole number; anything else is refused", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "start one and add to it");
    await toolCall(ws, "run_harness_task", { task: "first" }, "c0");
    for (const [index, bad] of [1.5, "abc", 0, 1000, true, "1.5"].entries()) {
      await toolCall(ws, "run_harness_task", { task: "x", task_number: bad }, `bad${index}`);
    }
    const refused = toolResults(ws).filter((r) => r.id.startsWith("bad"));
    expect(refused).toHaveLength(6);
    for (const r of refused) expect(r).toMatchObject({ isError: true, status: "failed", text: "invalid task number" });
    await toolCall(ws, "run_harness_task", { task: "also this", task_number: "1" }, "ok");
    expect(toolResults(ws).at(-1)).toEqual({ id: "ok", isError: false, status: "added", task: 1 });
    expect(log.enqueued).toEqual([["s1", "first"], ["s1", "also this"]]);
  });

  test("the session on screen is task 1 and the agent is told so right after it starts", async () => {
    log.focused = { id: "on-screen", title: "Fix parser", workspaceId: "ws1", busy: true };
    await show();
    const ws = await startVoice();
    expect(sent(ws).filter((m) => m.type === "contextual_update").map((m) => String(m.text))).toEqual([
      "Task 1 is the session on screen. To add to it, use task number 1.",
    ]);
  });

  test("an approval or a question is told to the agent as an update naming the task; an 'approve' tool call is refused and nothing is approved", async () => {
    await show({ surface: { permission: true } });
    const ws = await startVoice();
    await say(ws, "delete the build folder");
    await toolCall(ws, "run_harness_task", { task: "delete the build folder" });
    await act(async () => {
      log.watchers.get("s1")!.onStatus("busy");
      log.watchers.get("s1")!.onWaiting("permission");
    });
    await settle();
    expect(updates(ws)).toEqual([
      "[app update, not from the user] Task 1 is waiting for the user on screen: The task needs your approval. They must click; you cannot approve or answer for them.",
    ]);

    await say(ws, "yes, approve it");
    await toolCall(ws, "approve_permission", { id: "p1" }, "call-2");
    expect(toolResults(ws)[1]).toMatchObject({ id: "call-2", isError: true, status: "failed" });
    expect(log.approvals).toBe(0);
    byTestId("approve")!.click(); // approving stays a click
    expect(log.approvals).toBe(1);
  });

  test("'stop', the end-call close and the exit button leave voice and never stop the running task", async () => {
    log.focused = { id: "on-screen", title: "Fix parser", workspaceId: "ws1", busy: true };
    await show();
    let ws = await startVoice();
    await say(ws, "stop");
    expect(barOpen()).toBe(false);
    expect(ws.readyState).toBe(3);

    ws = await startVoice();
    await act(async () => {
      ws.serverClose(1000); // the agent's end_call
    });
    await settle();
    expect(barOpen()).toBe(false);

    ws = await startVoice();
    expect(liveOpen()).toBe(true);
    await act(async () => {
      byTestId("bbff-voice-exit")!.click();
    });
    await settle();
    expect(liveOpen()).toBe(false);
    expect(barOpen()).toBe(false);
    expect(ws.readyState).toBe(3);
    expect(log.stops).toBe(0);
    expect(log.enqueued).toEqual([]);
    expect(log.watchers.has("on-screen")).toBe(true); // still watched: the task keeps running
  });

  test("the voice bar is a status strip, not a modal: approval buttons stay clickable and Escape is left to the composer", async () => {
    await show({ surface: { permission: true } });
    await startVoice();
    await act(async () => {
      byTestId("bbff-live-show-session")!.click(); // the slim bar, not the live screen
    });
    const bar = byTestId("bbff-voice-bar")!;
    expect(bar.getAttribute("role")).toBe("status");
    expect(bar.getAttribute("aria-modal")).toBeNull();
    expect(byTestId("bbff-voice-overlay")).toBeNull();
    byTestId("approve")!.click();
    expect(log.approvals).toBe(1);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      byTestId("composer-input")!.dispatchEvent(escape);
    });
    await settle();
    expect(escape.defaultPrevented).toBe(false);
    expect(barOpen()).toBe(true);
  });

  test("two run_harness_task calls after one utterance start tasks 1 and 2, each with its own text", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "build a page and write the tests");
    await toolCall(ws, "run_harness_task", { task: "build a page" }, "c1");
    await toolCall(ws, "run_harness_task", { task: "write the tests" }, "c2");
    expect(toolResults(ws)).toEqual([
      { id: "c1", isError: false, status: "started", task: 1 },
      { id: "c2", isError: false, status: "started", task: 2 },
    ]);
    expect(log.enqueued).toEqual([["s1", "build a page"], ["s2", "write the tests"]]);
  });

  test("add_to_harness_task needs a valid task number and answers added", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "start one and add to it");
    await toolCall(ws, "run_harness_task", { task: "first" }, "c0");
    await toolCall(ws, "add_to_harness_task", { task: "more" }, "missing");
    await toolCall(ws, "add_to_harness_task", { task: "more", task_number: "nope" }, "bad");
    await toolCall(ws, "add_to_harness_task", { task: "more", task_number: 1 }, "ok");
    expect(toolResults(ws).slice(1)).toEqual([
      { id: "missing", isError: true, status: "failed", text: "invalid task number" },
      { id: "bad", isError: true, status: "failed", text: "invalid task number" },
      { id: "ok", isError: false, status: "added", task: 1 },
    ]);
    expect(log.enqueued).toEqual([["s1", "first"], ["s1", "more"]]);
  });

  test("the add tool with an unknown task number answers no_task and creates nothing", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "add to task nine");
    await toolCall(ws, "add_to_harness_task", { task: "more", task_number: 9 });
    expect(toolResults(ws)).toEqual([{ id: "call-1", isError: false, status: "no_task" }]);
    expect(log.created).toEqual([]);
  });

  test("the three harness tools share one per-utterance allowance", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "several things at once");
    await toolCall(ws, "run_harness_task", { task: "one" }, "c1");
    await toolCall(ws, "add_to_harness_task", { task: "two", task_number: 1 }, "c2");
    await toolCall(ws, "ask_bbff", { request: "three" }, "c3");
    await toolCall(ws, "ask_bbff", { request: "four" }, "c4");
    expect(toolResults(ws).at(-1)).toEqual({ id: "c4", isError: true, status: "failed", text: "the user has not asked for this" });
    expect(brainCalls).toHaveLength(1);
  });

  test("the old form, run_harness_task with a task number, still adds to that task", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "start one and add to it");
    await toolCall(ws, "run_harness_task", { task: "first" }, "c0");
    await toolCall(ws, "run_harness_task", { task: "more", task_number: 1 }, "c1");
    expect(toolResults(ws).at(-1)).toEqual({ id: "c1", isError: false, status: "added", task: 1 });
    expect(log.created).toEqual(["s1"]);
    expect(log.enqueued).toEqual([["s1", "first"], ["s1", "more"]]);
  });

  test("ask_bbff in Harness calls the Chat brain without a persona, creates no task and answers with the streamed text", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "what time is it in London");
    await toolCall(ws, "ask_bbff", { request: "what time is it in London" });
    expect(brainCalls).toHaveLength(1);
    expect(brainCalls[0]!.body.message).toBe("what time is it in London");
    expect(brainCalls[0]!.body).not.toHaveProperty("bbffId");
    expect(toolResults(ws)).toEqual([]);
    await act(async () => brainCalls[0]!.reply("It is ", "noon."));
    await settle();
    expect(toolResults(ws)).toEqual([{ id: "call-1", isError: false, status: "done", text: "It is noon." }]);
    expect(log.created).toEqual([]);
    expect(log.enqueued).toEqual([]);
    expect(createBbffChatStore().listChats()).toEqual([]);
    expect(Object.keys(localStorage).filter((key) => key.startsWith("bbff.chat"))).toEqual([]);
  });

  test("a task finishing while ask_bbff is pending goes out as an app update; the ask is answered by its own text", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "build it, and what is the capital of France");
    await toolCall(ws, "run_harness_task", { task: "build it" }, "c1");
    await toolCall(ws, "ask_bbff", { request: "capital of France" }, "c2");
    await act(async () => {
      log.watchers.get("s1")!.onStatus("busy");
      log.watchers.get("s1")!.onStatus("idle");
    });
    await settle();
    expect(toolResults(ws).map((r) => r.id)).toEqual(["c1"]);
    await act(async () => brainCalls[0]!.reply("Paris."));
    await settle();
    expect(toolResults(ws).at(-1)).toEqual({ id: "c2", isError: false, status: "done", text: "Paris." });
    expect(updates(ws)).toEqual([]);
    await hear(ws, audio(1));
    await act(async () => {
      for (const source of FakeAudioContext.instances[0]!.bufferSources) source.end();
    });
    await settle();
    expect(updates(ws)).toEqual([
      "[app update, not from the user] Task 1 finished. <result>The page is built.</result> Give a one or two sentence spoken summary.",
    ]);
  });

  test("a second ask_bbff while one is streaming answers busy", async () => {
    await show();
    const ws = await startVoice();
    await say(ws, "two questions");
    await toolCall(ws, "ask_bbff", { request: "first" }, "c1");
    await toolCall(ws, "ask_bbff", { request: "second" }, "c2");
    expect(toolResults(ws)).toEqual([{ id: "c2", isError: false, status: "busy" }]);
    expect(brainCalls).toHaveLength(1);
  });

  test("one Chat brain session id per voice session, a new one after voice ends and starts again; ending voice aborts the question", async () => {
    await show();
    let ws = await startVoice();
    await say(ws, "first question");
    await toolCall(ws, "ask_bbff", { request: "first" }, "c1");
    await act(async () => brainCalls[0]!.reply("One."));
    await settle();
    await say(ws, "follow up");
    await toolCall(ws, "ask_bbff", { request: "second" }, "c2");
    expect(brainCalls).toHaveLength(2);
    expect(brainCalls[1]!.body.sessionId).toBe(brainCalls[0]!.body.sessionId);
    expect(brainCalls[0]!.body.sessionId).toMatch(/^[0-9a-f-]{36}$/);

    await act(async () => {
      byTestId("bbff-voice-exit")!.click();
    });
    await settle();
    expect(brainCalls[1]!.signal?.aborted).toBe(true);

    ws = await startVoice();
    await say(ws, "after restart");
    await toolCall(ws, "ask_bbff", { request: "third" }, "c3");
    expect(brainCalls).toHaveLength(3);
    expect(brainCalls[2]!.body.sessionId).not.toBe(brainCalls[0]!.body.sessionId);
  });

  test("not signed in: the mic button is disabled and a click starts nothing; outside a BBFF build there is no button", async () => {
    await show({ signedIn: false });
    const button = byTestId("bbff-voice-mic")!;
    expect(button.disabled).toBe(true);
    await act(async () => {
      button.click();
    });
    await settle();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(barOpen()).toBe(false);

    await show({ enabled: false });
    expect(byTestId("bbff-voice-mic")).toBeNull();
  });
});
