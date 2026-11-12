/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";
import { BASE, CONFIG, FakeAudioContext, FakeWebSocket, installVoiceFakes, json } from "./bbff-voice-fakes";

const PAGE = "file:///C:/Program%20Files/BBFF/resources/app/dist/index.html";
const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: PAGE });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
const { createRoot } = await import("react-dom/client");
const { BbffAuthContext } = await import("../src/react-app/domains/cloud/bbff-auth-provider");
const { HarnessVoiceProvider, BbffVoiceMicButton } = await import("../src/react-app/domains/bbff-voice/harness-voice-dock");
const { useHarnessVoicePort } = await import("../src/react-app/domains/bbff-voice/voice-targets");
const { voiceDeadlines } = await import("../src/react-app/domains/bbff-voice/use-bbff-voice");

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

const text = (id: string, role: "user" | "assistant", body: string) => ({ id, role, parts: [{ type: "text" as const, text: body }] });
const TURN = [text("u1", "user", "build it"), text("a1", "assistant", "The page is built.")] as never;

type Surface = {
  sessionId: string;
  busy: boolean;
  messages?: unknown;
  admission?: "settled" | "pending" | "unresolved";
  permission?: unknown;
};
const log = { sent: [] as string[], queued: [] as string[], approvals: 0, stops: 0, created: [] as string[] };

/** Stands in for the focused session: publishes the voice port and shows approval and stop buttons. */
function FakeSurface(props: Surface) {
  useHarnessVoicePort({
    enabled: true,
    sessionId: props.sessionId,
    busy: props.busy,
    messages: (props.messages ?? []) as never,
    admission: props.admission ?? "settled",
    permission: (props.permission ?? null) as never,
    question: null,
    send: (value) => log.sent.push(value),
    queue: (value) => log.queued.push(value),
  });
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
const originalDeadline = voiceDeadlines.harness;

beforeEach(() => {
  restoreFakes = installVoiceFakes();
  log.sent = [];
  log.queued = [];
  log.approvals = 0;
  log.stops = 0;
  log.created = [];
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input) === `${BASE}/functions/v1/bbff-voice-agent-token`
      ? json({ signedUrl: SIGNED_URL, expiresAt: 1_800_000_060_000 })
      : new Response("", { status: 500 })) as typeof fetch;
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
  voiceDeadlines.harness = originalDeadline;
  restoreFakes();
});

async function settle(ms = 15) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

type View = { surface?: Surface; signedIn?: boolean; enabled?: boolean };
async function show({ surface, signedIn = true, enabled = true }: View = {}) {
  const auth = { status: signedIn ? "signed_in" : "signed_out", user: null, signIn: async () => ({ ok: true }), signOut: async () => {} } as never;
  await act(async () => {
    root.render(
      <BbffAuthContext.Provider value={auth}>
        <HarnessVoiceProvider enabled={enabled} createTask={(task) => void log.created.push(task)} tokenProvider={provider}>
          {surface ? <FakeSurface {...surface} /> : <BbffVoiceMicButton />}
          <input data-testid="composer-input" />
        </HarnessVoiceProvider>
      </BbffAuthContext.Provider>,
    );
  });
  await settle();
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;
const barOpen = () => byTestId("bbff-voice-bar") !== null;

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
    .map((m) => ({ id: m.tool_call_id as string, isError: m.is_error as boolean, ...(JSON.parse(String(m.result)) as { status: string; text?: string }) }));
const updates = (ws: FakeWebSocket) => sent(ws).filter((m) => m.type === "user_message").map((m) => String(m.text));

describe("Harness voice", () => {
  test("a spoken task with no session open creates the task with the spoken words and answers the tool with the finished result", async () => {
    await show();
    const ws = await startVoice();
    expect(sent(ws)[0]).toEqual({
      type: "conversation_initiation_client_data",
      dynamic_variables: { mode: "harness", persona_name: "", persona_instructions: "", first_line: t("bbff_voice.first_line_harness") },
    });
    await say(ws, "build me a landing page");
    await toolCall(ws, "run_harness_task", { task: "build me a landing page" });
    expect(log.created).toEqual(["build me a landing page"]);
    expect(toolResults(ws)).toEqual([]); // the new session has not appeared yet

    await show({ surface: { sessionId: "s-new", busy: true } });
    await show({ surface: { sessionId: "s-new", busy: false, messages: TURN } });
    expect(toolResults(ws)).toEqual([{ id: "call-1", isError: false, status: "done", text: "The page is built." }]);
    expect(log.sent).toEqual([]); // creating the task is the only send
  });

  test("a long task answers still_running at the deadline and the result reaches the agent as an update once the speaker is quiet", async () => {
    voiceDeadlines.harness = 40;
    await show({ surface: { sessionId: "s1", busy: false } });
    const ws = await startVoice();
    await say(ws, "refactor the parser");
    await toolCall(ws, "run_harness_task", { task: "refactor the parser" });
    expect(log.sent).toEqual(["refactor the parser"]);
    await show({ surface: { sessionId: "s1", busy: true } });
    await hear(ws, audio(1)); // "on it"
    await settle(80);
    expect(toolResults(ws)).toEqual([expect.objectContaining({ id: "call-1", status: "still_running" })]);

    await show({ surface: { sessionId: "s1", busy: false, messages: TURN } });
    expect(updates(ws)).toEqual([]); // the speaker is still busy
    await act(async () => {
      for (const source of FakeAudioContext.instances[0]!.bufferSources) source.end();
    });
    await settle();
    expect(updates(ws)).toHaveLength(1);
    expect(updates(ws)[0]).toStartWith("[app update, not from the user] <result>The page is built.</result>");
    expect(toolResults(ws)).toHaveLength(1);
  });

  test("an approval or a question is told to the agent as a prompt; an 'approve' tool call is refused and nothing is approved", async () => {
    await show({ surface: { sessionId: "s1", busy: false } });
    const ws = await startVoice();
    await say(ws, "delete the build folder");
    await toolCall(ws, "run_harness_task", { task: "delete the build folder" });
    await show({ surface: { sessionId: "s1", busy: true } });
    const permission = { id: "p1", permission: "bash", patterns: ["build/**"], metadata: { command: "rm -rf build" } };
    await show({ surface: { sessionId: "s1", busy: true, permission } });
    expect(toolResults(ws)).toEqual([{ id: "call-1", isError: false, status: "needs_user", text: "The task needs your approval to use bash" }]);
    expect(JSON.stringify(sent(ws))).not.toContain("rm -rf");

    await say(ws, "yes, approve it");
    await toolCall(ws, "approve_permission", { id: "p1" }, "call-2");
    expect(toolResults(ws)[1]).toMatchObject({ id: "call-2", isError: true, status: "failed" });
    expect(log.approvals).toBe(0);
    byTestId("approve")!.click(); // approving stays a click
    expect(log.approvals).toBe(1);
  });

  test("'stop', the end-call close and the exit button leave voice and never stop the running task", async () => {
    await show({ surface: { sessionId: "s1", busy: true } });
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
    expect(barOpen()).toBe(true);
    await act(async () => {
      byTestId("bbff-voice-exit")!.click();
    });
    await settle();
    expect(barOpen()).toBe(false);
    expect(ws.readyState).toBe(3);
    expect(log.stops).toBe(0);
    expect(log.sent).toEqual([]);
    expect(log.queued).toEqual([]);
  });

  test("the voice bar is a status strip, not a modal: approval buttons stay clickable and Escape is left to the composer", async () => {
    const permission = { id: "p1", permission: "bash", patterns: [], metadata: {} };
    await show({ surface: { sessionId: "s1", busy: true, permission } });
    await startVoice();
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

  test("ask_bbff is refused in Harness", async () => {
    await show({ surface: { sessionId: "s1", busy: false } });
    const ws = await startVoice();
    await say(ws, "what did we talk about");
    await toolCall(ws, "ask_bbff", { request: "what did we talk about" });
    expect(toolResults(ws)).toEqual([expect.objectContaining({ id: "call-1", isError: true, status: "failed" })]);
    expect(log.sent).toEqual([]);
    expect(log.created).toEqual([]);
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
