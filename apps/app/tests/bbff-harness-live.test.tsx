/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import { act } from "react";
import type { Root } from "react-dom/client";

import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";
import type { VoiceTaskEngine } from "../src/react-app/domains/bbff-voice/harness-voice-tasks";
import { BASE, CONFIG, FakeWebSocket, installVoiceFakes, json } from "./bbff-voice-fakes";

const PAGE = "file:///C:/Program%20Files/BBFF/resources/app/dist/index.html";
const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: PAGE });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
const { createRoot } = await import("react-dom/client");
const { BbffAuthContext } = await import("../src/react-app/domains/cloud/bbff-auth-provider");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
const { HarnessVoiceProvider, BbffVoiceMicButton } = await import("../src/react-app/domains/bbff-voice/harness-voice-dock");
const { HarnessLiveScreen } = await import("../src/react-app/domains/bbff-voice/harness-live-screen");
const { useUiStateStore } = await import("../src/react-app/shell/ui-state-store");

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

const log = {
  created: [] as string[],
  opened: [] as Array<[string, string]>,
  watchers: new Map<string, { onStatus: (status: "busy" | "idle") => void; onWaiting: (kind: "permission" | "question" | null) => void }>(),
};

const engine: VoiceTaskEngine = {
  canRun: () => true,
  createSession: async () => {
    const id = `s${log.created.length + 1}`;
    log.created.push(id);
    return { id, workspaceId: "ws1" };
  },
  enqueue: () => {},
  watch: (id, onStatus, onWaiting) => {
    log.watchers.set(id, { onStatus, onWaiting });
    return () => void log.watchers.delete(id);
  },
  finalText: async () => "Done.",
  reloadSessions: () => {},
  focusedSession: () => null,
};

/** The page: the session pane (live screen mounted inside it) and a side panel beside it. */
function FakePage() {
  return (
    <div>
      <main data-session-pane className="relative">
        <div data-composer-actions>
          <BbffVoiceMicButton />
        </div>
        <HarnessLiveScreen onOpenSession={(workspaceId, sessionId) => void log.opened.push([workspaceId, sessionId])} />
      </main>
      <aside data-testid="side-panel" data-voice-side-panel>
        <input data-testid="panel-input" />
      </aside>
      <input data-testid="composer-input" />
    </div>
  );
}

const originalFetch = globalThis.fetch;
let container: HTMLDivElement;
let root: Root;
let restoreFakes: () => void;

beforeEach(() => {
  restoreFakes = installVoiceFakes();
  log.created = [];
  log.opened = [];
  log.watchers.clear();
  useUiStateStore.setState({ sidePanelState: {} });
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
  restoreFakes();
});

async function settle(ms = 15) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function show() {
  const auth = { status: "signed_in", user: null, signIn: async () => ({ ok: true }), signOut: async () => {} } as never;
  await act(async () => {
    root.render(
      <LocalProvider>
      <BbffAuthContext.Provider value={auth}>
        <HarnessVoiceProvider enabled engine={engine} tokenProvider={provider}>
          <FakePage />
        </HarnessVoiceProvider>
      </BbffAuthContext.Provider>
      </LocalProvider>,
    );
  });
  await settle();
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;
const liveOpen = () => byTestId("bbff-live-screen") !== null;
const barOpen = () => byTestId("bbff-voice-bar") !== null;
const click = async (id: string) => {
  await act(async () => {
    byTestId(id)!.click();
  });
  await settle();
};

async function startVoice() {
  const before = FakeWebSocket.instances.length;
  await click("bbff-voice-mic");
  const ws = FakeWebSocket.instances[before]!;
  expect(ws).toBeDefined();
  await act(async () => {
    ws.open();
    ws.receive(METADATA);
  });
  await settle();
  return ws;
}

async function hear(ws: FakeWebSocket, message: unknown) {
  await act(async () => {
    ws.receive(message);
  });
  await settle();
}
const say = (ws: FakeWebSocket, words: string) => hear(ws, { type: "user_transcript", user_transcription_event: { user_transcript: words } });
/** Starts one task by voice and returns once its card exists. */
async function startTask(ws: FakeWebSocket, task: string, id: string) {
  await say(ws, task);
  await hear(ws, { type: "client_tool_call", client_tool_call: { tool_name: "run_harness_task", tool_call_id: id, parameters: { task }, event_id: 1, expects_response: true } });
}
const press = async (target: Element, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await settle();
  return event;
};

describe("Harness live screen", () => {
  test("voice on the Harness page shows the live screen inside the session pane with the avatar slot, the mode and an End button, and leaves the side panel uncovered", async () => {
    await show();
    expect(liveOpen()).toBe(false);
    await startVoice();
    const screen = byTestId("bbff-live-screen")!;
    expect(screen.closest("[data-session-pane]")).not.toBeNull();
    expect(byTestId("side-panel")!.closest("[data-session-pane]")).toBeNull();
    expect(screen.className).toContain("absolute inset-0");
    expect(byTestId("bbff-live-avatar")).not.toBeNull();
    expect(byTestId("bbff-voice-mode")!.textContent).toBe(t("bbff_voice.mode_listening"));
    expect(byTestId("bbff-voice-exit")!.textContent).toBe(t("bbff_voice.end_live"));
    expect(byTestId("bbff-live-tasks")!.textContent).toBe(t("bbff_voice.task_empty"));
    expect(barOpen()).toBe(false);

    const page = readFileSync(`${import.meta.dir}/../src/react-app/domains/session/chat/session-page.tsx`, "utf8");
    const main = page.slice(page.indexOf("<main data-session-pane"), page.indexOf("</main>"));
    expect(main).toContain('"relative flex h-full');
    expect(main).toContain("<HarnessLiveScreen");
  });

  test("End, Escape and the microphone toggle each end voice; Escape typed in an input does not", async () => {
    await show();
    for (const end of ["button", "escape", "mic"] as const) {
      const ws = await startVoice();
      expect(liveOpen()).toBe(true);
      if (end === "button") await click("bbff-voice-exit");
      else if (end === "escape") expect((await press(document.body, "Escape")).defaultPrevented).toBe(true);
      else await click("bbff-voice-mic");
      expect(liveOpen()).toBe(false);
      expect(ws.readyState).toBe(3);
    }
    await startVoice();
    for (const id of ["composer-input", "panel-input"]) {
      expect((await press(byTestId(id)!, "Escape")).defaultPrevented).toBe(false);
      expect(liveOpen()).toBe(true);
    }
  });

  test("Show session collapses to the slim bar with Back to live, which returns to the live screen; voice keeps running", async () => {
    await show();
    const ws = await startVoice();
    await click("bbff-live-show-session");
    expect(liveOpen()).toBe(false);
    expect(barOpen()).toBe(true);
    expect(ws.readyState).toBe(1);
    expect((await press(document.body, "Escape")).defaultPrevented).toBe(false); // the bar leaves Escape alone
    await click("bbff-voice-back-to-live");
    expect(liveOpen()).toBe(true);
    expect(barOpen()).toBe(false);
    expect(ws.readyState).toBe(1);
  });

  test("each voice task has a card with its number, title and status; Open on a waiting-for-you or finished task selects that session and shows the session", async () => {
    await show();
    const ws = await startVoice();
    await startTask(ws, "build the landing page", "c1");
    await startTask(ws, "fix the parser", "c2");
    const card = (n: number) => byTestId(`bbff-live-task-${n}`)!;
    expect(card(1).textContent).toContain(t("bbff_voice.task_number", { n: 1 }));
    expect(card(1).textContent).toContain("build the landing page");
    expect(card(1).textContent).toContain(t("bbff_voice.task_running"));
    expect(byTestId("bbff-live-task-1-open")).toBeNull(); // nothing to open while it works

    await act(async () => {
      log.watchers.get("s1")!.onStatus("busy");
      log.watchers.get("s1")!.onWaiting("permission");
      log.watchers.get("s2")!.onStatus("busy");
      log.watchers.get("s2")!.onStatus("idle");
    });
    await settle();
    expect(card(1).textContent).toContain(t("bbff_voice.task_needs_user"));
    expect(card(2).textContent).toContain(t("bbff_voice.task_done"));

    await click("bbff-live-task-1-open");
    expect(log.opened).toEqual([["ws1", "s1"]]);
    expect(liveOpen()).toBe(false);
    expect(barOpen()).toBe(true);

    await click("bbff-voice-back-to-live");
    await click("bbff-live-task-2-open");
    expect(log.opened.at(-1)).toEqual(["ws1", "s2"]);
    expect(barOpen()).toBe(true);
  });

  test("clicking a running task's card selects its session and stays live", async () => {
    await show();
    const ws = await startVoice();
    await startTask(ws, "build the landing page", "c1");
    await act(async () => {
      log.watchers.get("s1")!.onStatus("busy");
    });
    await click("bbff-live-task-1-select");
    expect(log.opened).toEqual([["ws1", "s1"]]);
    expect(liveOpen()).toBe(true);
    expect(barOpen()).toBe(false);
  });

  test("when a voice task's session opens a side panel, the live screen selects that session so its panel shows", async () => {
    await show();
    const ws = await startVoice();
    await startTask(ws, "look something up online", "c1");
    await act(async () => {
      useUiStateStore.getState().setSidePanelState("not-a-voice-task", "panel");
    });
    expect(log.opened).toEqual([]); // sessions that are not voice tasks are ignored
    await act(async () => {
      useUiStateStore.getState().setSidePanelState("s1", "panel");
    });
    expect(log.opened).toEqual([["ws1", "s1"]]);
    expect(liveOpen()).toBe(true);
    await act(async () => {
      useUiStateStore.getState().setSidePanelState("s1", null); // closing never selects or reopens anything
    });
    expect(log.opened).toHaveLength(1);
  });

  test("a new voice session always starts on the live screen", async () => {
    await show();
    await startVoice();
    await click("bbff-live-show-session");
    expect(barOpen()).toBe(true);
    await click("bbff-voice-exit");
    expect(barOpen()).toBe(false);
    await startVoice();
    expect(liveOpen()).toBe(true);
    expect(barOpen()).toBe(false);
  });

  test("the microphone button shows its active state and End voice label while voice runs", async () => {
    await show();
    const mic = byTestId("bbff-voice-mic")!;
    expect(mic.getAttribute("aria-label")).toBe(t("bbff_voice.start"));
    expect(mic.className).not.toContain("bg-primary");
    await startVoice();
    expect(mic.getAttribute("aria-label")).toBe(t("bbff_voice.mic_end"));
    expect(mic.getAttribute("title")).toBe(t("bbff_voice.mic_end"));
    expect(mic.getAttribute("aria-pressed")).toBe("true");
    expect(mic.className).toContain("bg-primary text-primary-foreground");
  });
});
