/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";
import { Phone } from "lucide-react";

import type { SupabaseSession } from "../src/app/lib/supabase-auth";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const { getSharedAccessTokenProvider } = await import("../src/app/lib/bbff-session");
const { CALL_AUDIO_MAX_BYTES } = await import("../src/app/lib/bbff-calls");
const { BbffCallsPage } = await import("../src/react-app/domains/calls/bbff-calls-page");
const { formatCallTime } = await import("../src/react-app/domains/calls/bbff-call-row");
const features = await import("../src/react-app/shell/bbff-features");

// The page, the hook, the calls API, the data client and the token provider are the real code. The
// world they read from is fake: the distribution (BBFF or not), the desktop session store, `fetch`
// (a small row-level-security imitation: rows and files are only visible to their owner) and the
// object-URL functions.

const BASE = "https://fake-project.supabase.test";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AUDIO = new Uint8Array([1, 2, 3, 4, 5]);

type Row = Record<string, any>;
type Call = { url: URL; method: string; headers: Record<string, string> };

const original = { fetch: globalThis.fetch, createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };

let desktopSession: SupabaseSession | null = null;
let db: Row[] = [];
let calls: Call[] = [];
let listGate: Promise<void> | null = null;
let listStatus = 200;
let listFails = false;
let audioStatus = 200;
let audioHeaders: Record<string, string> = {};
let audioGates = new Map<string, Promise<void>>();
let created: Blob[] = [];
let revoked: string[] = [];

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

function session(userId: string): SupabaseSession {
  return { accessToken: `token-${userId}`, refreshToken: `refresh-${userId}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function row(id: string, createdAt: string, extra?: Row): Row {
  return {
    id,
    user_id: A,
    chat_id: "chat-1",
    vapi_call_id: `vapi-${id}`,
    message_id: null,
    storage_path: `${A}/${id}.wav`,
    duration_sec: 125,
    ended_reason: "customer-ended-call",
    transcript: `transcript ${id}`,
    created_at: createdAt,
    ...extra,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const userOf = (headers: Record<string, string>) => headers.Authorization?.replace("Bearer token-", "");

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const call: Call = { url, method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) } };
  calls.push(call);
  const me = userOf(call.headers);
  if (url.pathname === "/rest/v1/call_recordings") {
    if (listGate) await listGate;
    if (listFails) throw new TypeError("offline");
    if (listStatus !== 200) return json({ message: "denied" }, listStatus);
    return json(db.filter((r) => r.user_id === me).map((r) => ({ ...r })));
  }
  const prefix = "/storage/v1/object/authenticated/call-recordings/";
  if (url.pathname.startsWith(prefix)) {
    const path = decodeURIComponent(url.pathname.slice(prefix.length));
    const gate = audioGates.get(path);
    if (gate) await gate;
    if (audioStatus !== 200) return new Response("nope", { status: audioStatus });
    if (path.split("/")[0] !== me) return new Response("{}", { status: 404 });
    return new Response(AUDIO, { status: 200, headers: { "Content-Type": "audio/wav", ...audioHeaders } });
  }
  return json({}, 404);
}

function installWorld(options?: { bbff?: boolean }) {
  const bbff = options?.bbff ?? true;
  (window as any).__HARNESS_ELECTRON__ = {
    meta: { distribution: { supabaseUrl: bbff ? BASE : "", supabaseAnonKey: bbff ? "fake-anon-key" : "" } },
    invokeDesktop: async (command: string, ...args: unknown[]) => {
      if (command === "authReadSession") return desktopSession;
      if (command === "authStoreSession") desktopSession = args[0] as SupabaseSession;
      if (command === "authClearSession") desktopSession = null;
      return undefined;
    },
  };
}

beforeEach(() => {
  desktopSession = session(A);
  db = [];
  calls = [];
  listGate = null;
  listStatus = 200;
  listFails = false;
  audioStatus = 200;
  audioHeaders = {};
  audioGates = new Map();
  created = [];
  revoked = [];
  installWorld();
  setGlobal("fetch", fakeFetch);
  URL.createObjectURL = ((blob: Blob) => {
    created.push(blob);
    return `blob:fake/${created.length}`;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((url: string) => {
    revoked.push(url);
  }) as typeof URL.revokeObjectURL;
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  await act(async () => {
    await settle();
  });
  setGlobal("fetch", original.fetch);
  URL.createObjectURL = original.createObjectURL;
  URL.revokeObjectURL = original.revokeObjectURL;
  delete (window as any).__HARNESS_ELECTRON__;
});

afterAll(async () => {
  if (registeredDom) await GlobalRegistrator.unregister();
});

async function settle() {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function flush() {
  await act(async () => {
    await settle();
  });
}

async function mountPage() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<BbffCallsPage />);
  });
  await flush();
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const qa = (testId: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
const rows = () => qa("bbff-call-row");
const text = (el: Element | null | undefined) => el?.textContent ?? "";
const listGets = () => calls.filter((c) => c.url.pathname === "/rest/v1/call_recordings");
const downloads = () => calls.filter((c) => c.url.pathname.startsWith("/storage/"));
const ids = () => rows().map((r) => r.dataset.callId ?? "");

async function click(el: Element | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
    await settle();
  });
}

const T1 = "2026-11-01T12:00:00Z";
const T2 = "2026-10-31T09:30:00Z";
const T3 = "2026-10-01T08:15:00Z";

function seed() {
  db = [row("c-old", T3, { ended_reason: "voicemail", duration_sec: 7 }), row("c-new", T1), row("c-mid", T2, { storage_path: null, duration_sec: null, ended_reason: "pipeline-error-llm-failed", transcript: null })];
}

describe("the Calls list", () => {
  test("shows the user's calls newest first with local time, duration and a readable ending; Play only where there is audio", async () => {
    seed();
    await mountPage();

    const list = listGets();
    expect(list).toHaveLength(1);
    expect(list[0]!.headers.Authorization).toBe("Bearer token-" + A);
    expect(list[0]!.url.searchParams.get("order")).toBe("created_at.desc");

    const shown = rows();
    expect(shown).toHaveLength(3);
    expect(shown.map((r) => text(r.querySelector('[data-testid="bbff-call-time"]')))).toEqual([T1, T2, T3].map((iso) => formatCallTime(Date.parse(iso))));
    expect(shown.map((r) => text(r.querySelector('[data-testid="bbff-call-duration"]')))).toEqual(["2:05", "--", "0:07"]);
    expect(shown.map((r) => text(r.querySelector('[data-testid="bbff-call-reason"]')))).toEqual([
      "The other person hung up",
      "Ended: pipeline error llm failed",
      "Reached voicemail",
    ]);
    expect(shown.map((r) => r.querySelector('[data-testid="bbff-call-play"]') !== null)).toEqual([true, false, true]);
    expect(text(q("bbff-calls-page"))).toContain("Calls");
    // Read-only: a row only has Play and the transcript toggle; no form fields anywhere.
    expect(shown.flatMap((r) => [...r.querySelectorAll("button")].map((b) => text(b)))).toEqual(["Play", "Show transcript", "Play", "Show transcript"]);
    expect(document.querySelector("input, textarea, select, form")).toBeNull();
    expect(ids()).toEqual(["c-new", "c-mid", "c-old"]);
  });

  test("an empty table shows the empty state, not an error", async () => {
    await mountPage();
    expect(q("bbff-calls-empty")).not.toBeNull();
    expect(text(q("bbff-calls-empty"))).toContain("No calls yet");
    expect(q("bbff-calls-error")).toBeNull();
    expect(rows()).toHaveLength(0);
  });

  test("shows a loading state until the list arrives", async () => {
    const g = gate();
    listGate = g.promise;
    seed();
    await mountPage();
    expect(q("bbff-calls-loading")).not.toBeNull();
    expect(rows()).toHaveLength(0);
    g.open();
    await flush();
    expect(q("bbff-calls-loading")).toBeNull();
    expect(rows()).toHaveLength(3);
  });

  test("a failed list shows a short message and Try again reloads it", async () => {
    seed();
    listStatus = 500;
    await mountPage();
    expect(text(q("bbff-calls-error"))).toContain("The service had a problem. Try again.");
    expect(rows()).toHaveLength(0);

    listStatus = 200;
    await click(q("bbff-calls-error")!.querySelector("button"));
    expect(q("bbff-calls-error")).toBeNull();
    expect(rows()).toHaveLength(3);
    expect(listGets()).toHaveLength(2);
  });

  test("each failure kind reads as its own short message", async () => {
    const cases: [number | "offline", string][] = [
      [403, "You do not have access to your calls."],
      [429, "Too many requests. Wait a moment and try again."],
      ["offline", "Could not reach the service. Check your connection."],
    ];
    for (const [failure, message] of cases) {
      listStatus = failure === "offline" ? 200 : failure;
      listFails = failure === "offline";
      await mountPage();
      expect(text(q("bbff-calls-error"))).toContain(message);
      await act(async () => root!.unmount());
      host!.remove();
    }
  });

  test("refreshes quietly when the window gets focus, and a failed quiet refresh keeps what is on screen", async () => {
    seed();
    await mountPage();
    expect(rows()).toHaveLength(3);

    db.push(row("c-newest", "2026-11-02T10:00:00Z"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(listGets()).toHaveLength(2);
    expect(ids()).toHaveLength(4);
    expect(q("bbff-calls-loading")).toBeNull();

    listFails = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(listGets()).toHaveLength(3);
    expect(rows()).toHaveLength(4);
    expect(q("bbff-calls-error")).toBeNull();
  });
});

describe("the transcript", () => {
  const NASTY = '<b>bold</b> <img src=x onerror="alert(1)"> **not markdown** [link](http://evil.test)\nsecond line   spaced';

  test("is collapsed until asked for, then shows as inert plain text that keeps its line breaks", async () => {
    db = [row("c-1", T1, { transcript: NASTY })];
    await mountPage();
    expect(q("bbff-call-transcript")).toBeNull();

    const toggle = q("bbff-call-transcript-toggle")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const pre = q("bbff-call-transcript")!;
    expect(pre.textContent).toBe(NASTY);
    expect(pre.children).toHaveLength(0);
    expect(pre.querySelector("b, img, a")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(pre.innerHTML).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(pre.className).toContain("whitespace-pre-wrap");
    expect(pre.className).toContain("select-text");

    await click(toggle);
    expect(q("bbff-call-transcript")).toBeNull();
  });

  test("a call without a transcript says so and has no toggle", async () => {
    db = [row("c-1", T1, { transcript: null })];
    await mountPage();
    expect(q("bbff-call-transcript-toggle")).toBeNull();
    expect(text(rows()[0])).toContain("No transcript");
  });
});

describe("playback", () => {
  const play = (id: string) => rows()[ids().indexOf(id)]!.querySelector<HTMLElement>('[data-testid="bbff-call-play"]');
  const audioOf = (id: string) => rows()[ids().indexOf(id)]!.querySelector("audio");

  async function mountTwo() {
    db = [row("c-1", T1), row("c-2", T2)];
    await mountPage();
    expect(ids()).toEqual(["c-1", "c-2"]);
  }

  test("nothing is downloaded when the list loads; Play downloads once with the user's token, then a native audio element gets the blob URL", async () => {
    await mountTwo();
    expect(downloads()).toHaveLength(0);
    expect(created).toHaveLength(0);
    expect(document.querySelector("audio")).toBeNull();

    const g = gate();
    audioGates.set(`${A}/c-1.wav`, g.promise);
    await click(play("c-1"));
    // Downloading: a loading state on the button, no audio element yet.
    expect(downloads()).toHaveLength(1);
    expect(downloads()[0]!.headers.Authorization).toBe("Bearer token-" + A);
    expect(downloads()[0]!.headers.apikey).toBe("fake-anon-key");
    expect(downloads()[0]!.url.pathname).toBe(`/storage/v1/object/authenticated/call-recordings/${A}/c-1.wav`);
    expect(play("c-1")!.hasAttribute("disabled")).toBe(true);
    expect(text(play("c-1"))).toBe("Loading...");
    expect(document.querySelector("audio")).toBeNull();

    g.open();
    await flush();
    const audio = audioOf("c-1")!;
    expect(audio).not.toBeNull();
    expect(audio.tagName).toBe("AUDIO");
    expect(audio.hasAttribute("controls")).toBe(true);
    expect(audio.getAttribute("src")).toBe("blob:fake/1");
    expect(created).toHaveLength(1);
    expect(created[0]!.size).toBe(AUDIO.length);
    expect(revoked).toEqual([]);
    // The other row was never touched.
    expect(downloads()).toHaveLength(1);
    expect(audioOf("c-2")).toBeNull();
    expect(play("c-2")).toBeTruthy();
  });

  test("only one recording is loaded at a time: playing another revokes the previous object URL", async () => {
    await mountTwo();
    await click(play("c-1"));
    expect(audioOf("c-1")!.getAttribute("src")).toBe("blob:fake/1");

    await click(play("c-2"));
    expect(revoked).toEqual(["blob:fake/1"]);
    expect(audioOf("c-1")).toBeNull();
    expect(audioOf("c-2")!.getAttribute("src")).toBe("blob:fake/2");
    expect(document.querySelectorAll("audio")).toHaveLength(1);
    expect(play("c-1")).toBeTruthy();

    await click(play("c-1"));
    expect(revoked).toEqual(["blob:fake/1", "blob:fake/2"]);
    expect(audioOf("c-1")!.getAttribute("src")).toBe("blob:fake/3");
    expect(document.querySelectorAll("audio")).toHaveLength(1);
    expect(downloads()).toHaveLength(3);
  });

  test("a download that finishes after another recording was chosen is dropped (no URL is made for it)", async () => {
    await mountTwo();
    const slow = gate();
    audioGates.set(`${A}/c-1.wav`, slow.promise);
    await click(play("c-1"));
    await click(play("c-2"));
    expect(audioOf("c-2")!.getAttribute("src")).toBe("blob:fake/1");

    slow.open();
    await flush();
    expect(created).toHaveLength(1);
    expect(revoked).toEqual([]);
    expect(audioOf("c-1")).toBeNull();
    expect(audioOf("c-2")!.getAttribute("src")).toBe("blob:fake/1");
  });

  test("leaving the page revokes the loaded object URL, and a download still running makes none", async () => {
    await mountTwo();
    await click(play("c-1"));
    expect(created).toHaveLength(1);
    await act(async () => root!.unmount());
    expect(revoked).toEqual(["blob:fake/1"]);

    root = null;
    host!.remove();
    revoked = [];
    created = [];
    calls = [];
    const late = gate();
    audioGates.set(`${A}/c-1.wav`, late.promise);
    await mountPage();
    await click(play("c-1"));
    expect(downloads()).toHaveLength(1);
    await act(async () => root!.unmount());
    late.open();
    await flush();
    expect(created).toHaveLength(0);
    expect(revoked).toEqual([]);
  });

  test("signing out clears the list and revokes the loaded recording", async () => {
    await mountTwo();
    await click(play("c-1"));
    expect(document.querySelector("audio")).not.toBeNull();

    await act(async () => {
      await getSharedAccessTokenProvider().signOut();
      await settle();
    });
    expect(revoked).toEqual(["blob:fake/1"]);
    expect(document.querySelector("audio")).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(text(q("bbff-calls-error"))).toContain("Please sign in again.");
  });

  test("a different signed-in user gets a cleared, reloaded list and the previous recording is revoked; a token refresh for the same user changes nothing", async () => {
    await mountTwo();
    await click(play("c-1"));
    const before = listGets().length;

    await act(async () => {
      await getSharedAccessTokenProvider().setSession({ ...session(A), accessToken: "token-" + A });
      await settle();
    });
    expect(listGets()).toHaveLength(before);
    expect(revoked).toEqual([]);
    expect(document.querySelector("audio")).not.toBeNull();

    db.push(row("c-b", T1, { user_id: B, transcript: "only b" }));
    await act(async () => {
      await getSharedAccessTokenProvider().setSession(session(B));
      await settle();
    });
    expect(revoked).toEqual(["blob:fake/1"]);
    expect(document.querySelector("audio")).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(text(rows()[0])).not.toContain("transcript c-1");
    expect(listGets().at(-1)!.headers.Authorization).toBe("Bearer token-" + B);
  });

  test("a focus refresh keeps the loaded recording", async () => {
    await mountTwo();
    await click(play("c-1"));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(revoked).toEqual([]);
    expect(audioOf("c-1")!.getAttribute("src")).toBe("blob:fake/1");
    expect(downloads()).toHaveLength(1);
  });

  test("a failed download shows a short message on that row, nothing else changes, and pressing Play again retries", async () => {
    await mountTwo();
    audioStatus = 404;
    await click(play("c-1"));
    const message = rows()[0]!.querySelector('[data-testid="bbff-call-play-error"]');
    expect(text(message)).toBe("Could not play this recording. That recording is no longer available.");
    expect(rows()[1]!.querySelector('[data-testid="bbff-call-play-error"]')).toBeNull();
    expect(document.querySelector("audio")).toBeNull();
    expect(created).toHaveLength(0);
    expect(play("c-1")!.hasAttribute("disabled")).toBe(false);
    expect(rows()).toHaveLength(2);

    audioStatus = 200;
    await click(play("c-1"));
    expect(rows()[0]!.querySelector('[data-testid="bbff-call-play-error"]')).toBeNull();
    expect(audioOf("c-1")!.getAttribute("src")).toBe("blob:fake/1");
  });

  test("a recording over 100 MB says it is too large; a path in someone else's folder is refused without a download", async () => {
    await mountTwo();
    audioHeaders = { "content-length": String(CALL_AUDIO_MAX_BYTES + 1) };
    await click(play("c-1"));
    expect(text(rows()[0]!.querySelector('[data-testid="bbff-call-play-error"]'))).toBe("Could not play this recording. This recording is too large to play here.");
    expect(created).toHaveLength(0);
    audioHeaders = {};

    await act(async () => root!.unmount());
    root = null;
    host!.remove();
    calls = [];
    db = [row("c-x", T1, { storage_path: `${B}/c-x.wav` })];
    await mountPage();
    await click(q("bbff-call-play"));
    expect(text(q("bbff-call-play-error"))).toContain("That request was not accepted.");
    expect(downloads()).toHaveLength(0);
  });
});

describe("outside a BBFF build", () => {
  test("the page fetches nothing and says BBFF cloud is not set up", async () => {
    seed();
    installWorld({ bbff: false });
    await mountPage();
    expect(calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
    expect(text(q("bbff-calls-error"))).toContain("BBFF cloud is not set up in this build.");
  });
});

describe("the calls feature in the registry", () => {
  test("it is registered after the other BBFF features with the Phone icon in BBFF builds, and absent everywhere else", () => {
    const ids = features.listBbffFeatures().map((f) => f.id);
    expect(ids).toContain("calls");
    expect(ids.indexOf("scheduled")).toBeLessThan(ids.indexOf("calls"));
    const feature = features.listBbffFeatures().find((f) => f.id === "calls")!;
    expect(feature.path).toBe("/calls");
    expect(feature.titleKey).toBe("bbff_feature.calls.title");
    expect(feature.icon).toBe(Phone);
    expect(feature.sidebar).toBe("primary");
    expect(feature.settingsSection).toBeUndefined();

    expect(features.bbffSidebarFeatures().map((f) => f.id)).toContain("calls");
    expect(features.bbffFeatureRoutePaths()).toContain("/calls/*");
    expect(features.findBbffFeatureForPath("/calls")?.id).toBe("calls");
    expect(features.findBbffFeatureForPath("/calls/x")?.id).toBe("calls");

    installWorld({ bbff: false });
    expect(features.enabledBbffFeatures()).toEqual([]);
    expect(features.bbffSidebarFeatures().map((f) => f.id)).not.toContain("calls");
    expect(features.bbffFeatureRoutePaths()).not.toContain("/calls/*");
    expect(features.findBbffFeatureForPath("/calls")).toBeNull();
    expect(features.bbffFeatureSettingsTabs()).toEqual([]);
  });
});
