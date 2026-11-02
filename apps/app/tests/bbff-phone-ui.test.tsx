/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import type { SupabaseSession } from "../src/app/lib/supabase-auth";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const { getSharedAccessTokenProvider } = await import("../src/app/lib/bbff-session");
const { BbffPhoneSettings, formatCountdown } = await import("../src/react-app/domains/bbff-phone/bbff-phone-settings");
const { PHONE_POLL_MS } = await import("../src/react-app/domains/bbff-phone/use-bbff-phone");
const features = await import("../src/react-app/shell/bbff-features");
const { t } = await import("../src/i18n");

// The page, the hook, the phone API, the data client and the token provider are the real code. The world
// they read from is fake: the distribution (BBFF or not), the desktop session store, `fetch` (a small
// imitation of row-level security plus of the `bbff-phone` Edge Function), the clock and the interval timers.

const BASE = "https://fake-project.supabase.test";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NOW = Date.parse("2026-11-02T12:00:00Z");
const PHONE = "+15555551234";
const HASH = "00112233445566778899aabbccddeeff:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

type Row = Record<string, any>;
type Call = { url: URL; method: string; headers: Record<string, string>; body?: string };
type Timer = { fn: () => void; ms: number };

const original = {
  fetch: globalThis.fetch,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  visibility: Object.getOwnPropertyDescriptor(document, "visibilityState"),
};

let desktopSession: SupabaseSession | null = null;
let rows: Record<string, Row> = {};
let calls: Call[] = [];
let codes: string[] = [];
let readGate: Promise<void> | null = null;
let readStatus = 200;
let readFails = false;
let fnGate: Promise<void> | null = null;
let fnStatus = 200;
let intervals = new Map<number, Timer>();
let hidden = false;

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

function session(userId: string): SupabaseSession {
  return { accessToken: `token-${userId}`, refreshToken: `refresh-${userId}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const userOf = (headers: Record<string, string>) => headers.Authorization?.replace("Bearer token-", "");

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const call: Call = {
    url,
    method: init?.method ?? "GET",
    headers: { ...(init?.headers as Record<string, string>) },
    body: typeof init?.body === "string" ? init.body : undefined,
  };
  calls.push(call);
  const me = userOf(call.headers)!;

  if (url.pathname === "/rest/v1/user_settings" && call.method === "GET") {
    if (readGate) await readGate;
    if (readFails) throw new TypeError("offline");
    if (readStatus !== 200) return json({ message: "denied" }, readStatus);
    const own = rows[me];
    if (url.searchParams.get("pin_hash") === "not.is.null") return json(own && own.pin_hash != null ? [{ user_id: me }] : []);
    const columns = (url.searchParams.get("select") ?? "*").split(",");
    return json(own ? [Object.fromEntries(columns.filter((c) => c in own).map((c) => [c, own[c]]))] : []);
  }

  if (url.pathname === "/functions/v1/bbff-phone" && call.method === "POST") {
    if (fnGate) await fnGate;
    if (fnStatus !== 200) return json({ error: "x", message: "m" }, fnStatus);
    const body = JSON.parse(call.body!);
    const own = (rows[me] ??= { user_id: me });
    if (body.action === "link_code") {
      const code = codes.shift() ?? "999999";
      const expiresAt = Date.now() + 600_000;
      own.phone_link_code = code;
      own.phone_link_expires_at = new Date(expiresAt).toISOString();
      return json({ code, expiresAt });
    }
    if (body.action === "unlink") {
      Object.assign(own, { phone: null, phone_verified_at: null, phone_link_code: null, phone_link_expires_at: null });
      return json({ ok: true });
    }
    if (body.action === "set_pin") {
      if (!/^\d{4,6}$/.test(body.pin)) return json({ error: "invalid_pin", message: "x" }, 400);
      Object.assign(own, { pin_hash: HASH, pin_fail_count: 0, pin_fail_day: null, pin_locked: false });
      return json({ ok: true });
    }
    return json({ error: "unknown_action", message: "x" }, 400);
  }
  return json({}, 404);
}

/** What the phone workflow does when the user says the code on a call. */
function phoneCallCompleted(userId: string) {
  Object.assign(rows[userId], { phone: PHONE, phone_verified_at: new Date().toISOString(), phone_link_code: null, phone_link_expires_at: null });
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
  setSystemTime(new Date(NOW));
  desktopSession = session(A);
  rows = {};
  calls = [];
  codes = ["046213", "718203", "500500"];
  readGate = fnGate = null;
  readStatus = fnStatus = 200;
  readFails = false;
  hidden = false;
  intervals = new Map();
  installWorld();
  setGlobal("fetch", fakeFetch);
  let nextTimer = 1000;
  setGlobal("setInterval", (fn: () => void, ms: number) => {
    intervals.set(++nextTimer, { fn, ms });
    return nextTimer;
  });
  setGlobal("clearInterval", (id: number) => {
    intervals.delete(id);
  });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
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
  setGlobal("setInterval", original.setInterval);
  setGlobal("clearInterval", original.clearInterval);
  if (original.visibility) Object.defineProperty(document, "visibilityState", original.visibility);
  else delete (document as any).visibilityState;
  delete (window as any).__HARNESS_ELECTRON__;
  setSystemTime();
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
    root!.render(<BbffPhoneSettings />);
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
const text = (el: Element | null | undefined) => el?.textContent ?? "";
const page = () => text(q("bbff-phone-settings"));
const reads = () => calls.filter((c) => c.url.pathname === "/rest/v1/user_settings");
const fnCalls = () => calls.filter((c) => c.url.pathname === "/functions/v1/bbff-phone");
const timers = (ms: number) => [...intervals.values()].filter((timer) => timer.ms === ms);
const pinInput = () => q("bbff-phone-pin-input") as HTMLInputElement;

function button(label: string): HTMLButtonElement | null {
  return [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;
}

async function click(el: Element | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
    await settle();
  });
}

async function typePin(value: string) {
  await act(async () => {
    const input = pinInput();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  });
}

/** Moves the clock and runs the interval callbacks of one period (the callbacks read the clock themselves). */
async function advance(ms: number, period: number) {
  setSystemTime(new Date(Date.now() + ms));
  await act(async () => {
    for (const timer of [...intervals.values()]) if (timer.ms === period) timer.fn();
    await settle();
  });
}

const linkedRow = (extra?: Row): Row => ({ user_id: A, phone: PHONE, phone_verified_at: "2026-11-01T10:00:00Z", ...extra });

describe("the Phone calls settings section", () => {
  test("a new user: no phone, no PIN; reads their own row with their token; nothing polls or ticks", async () => {
    await mountPage();
    expect(text(q("bbff-phone-status"))).toBe("No phone is linked.");
    expect(button("Link my phone")).not.toBeNull();
    expect(text(q("bbff-phone-pin-status"))).toBe("No PIN is set yet.");
    expect(button("Set PIN")).not.toBeNull();
    expect(q("bbff-phone-code")).toBeNull();

    expect(reads()).toHaveLength(2);
    for (const read of reads()) {
      expect(read.headers.Authorization).toBe("Bearer token-" + A);
      expect(read.headers.apikey).toBe("fake-anon-key");
      expect(read.url.searchParams.get("select")).not.toContain("pin_hash");
    }
    expect(fnCalls()).toHaveLength(0);
    expect(timers(PHONE_POLL_MS)).toHaveLength(0);
    expect(intervals.size).toBe(0);
  });

  test("shows a loading state until the row arrives", async () => {
    const g = gate();
    readGate = g.promise;
    await mountPage();
    expect(q("bbff-phone-loading")).not.toBeNull();
    expect(q("bbff-phone-link-section")).toBeNull();
    g.open();
    await flush();
    expect(q("bbff-phone-loading")).toBeNull();
    expect(q("bbff-phone-link-section")).not.toBeNull();
  });

  test("Link my phone asks the Edge Function for a code and shows it with the instruction and a countdown; no phone number is invented", async () => {
    await mountPage();
    await click(button("Link my phone"));

    expect(fnCalls()).toHaveLength(1);
    expect(fnCalls()[0]!.method).toBe("POST");
    expect(fnCalls()[0]!.headers.Authorization).toBe("Bearer token-" + A);
    expect(JSON.parse(fnCalls()[0]!.body!)).toEqual({ action: "link_code" });

    expect(text(q("bbff-phone-code"))).toBe("046213");
    expect(page()).toContain("Call the BBFF line from your phone and say this code.");
    expect(text(q("bbff-phone-countdown"))).toBe("Expires in 10:00");
    expect(button("New code")).not.toBeNull();
    expect(button("Link my phone")).toBeNull();
    // the text names "the BBFF line" and gives no number to dial
    const shown = text(q("bbff-phone-link-section")).replace("046213", "");
    expect(shown).not.toMatch(/\+?\d[\d\s().-]{6,}\d/);
    expect(document.querySelector('a[href^="tel:"]')).toBeNull();
    // while a code shows: one polling timer (5 s) and one countdown timer (1 s)
    expect(timers(PHONE_POLL_MS)).toHaveLength(1);
    expect(timers(1000)).toHaveLength(1);
  });

  test("the countdown follows the clock; when the code runs out it says so and offers Link my phone again", async () => {
    await mountPage();
    await click(button("Link my phone"));
    expect(text(q("bbff-phone-countdown"))).toBe("Expires in 10:00");
    await advance(1000, 1000);
    expect(text(q("bbff-phone-countdown"))).toBe("Expires in 9:59");
    await advance(60_000, 1000);
    expect(text(q("bbff-phone-countdown"))).toBe("Expires in 8:59");
    await advance(540_000, 1000);
    expect(q("bbff-phone-code")).toBeNull();
    expect(text(q("bbff-phone-code-expired"))).toContain("That code expired. Request a new one.");
    expect(page()).not.toContain("046213");
    expect(button("Link my phone")).not.toBeNull();

    await click(button("Link my phone"));
    expect(text(q("bbff-phone-code"))).toBe("718203");
    expect(text(q("bbff-phone-countdown"))).toBe("Expires in 10:00");
  });

  test("New code replaces the shown code", async () => {
    await mountPage();
    await click(button("Link my phone"));
    await click(button("New code"));
    expect(fnCalls()).toHaveLength(2);
    expect(text(q("bbff-phone-code"))).toBe("718203");
    expect(page()).not.toContain("046213");
  });

  test("while a code shows, the row is read every 5 s and the screen flips to linked when the call completes; polling then stops", async () => {
    await mountPage();
    await click(button("Link my phone"));
    const before = reads().length;

    await advance(PHONE_POLL_MS, PHONE_POLL_MS);
    expect(reads().length).toBe(before + 2);
    expect(text(q("bbff-phone-code"))).toBe("046213");

    phoneCallCompleted(A);
    await advance(PHONE_POLL_MS, PHONE_POLL_MS);
    expect(q("bbff-phone-code")).toBeNull();
    expect(text(q("bbff-phone-status"))).toBe("Phone ending in …1234 is linked.");
    expect(button("Unlink")).not.toBeNull();
    expect(button("Link my phone")).toBeNull();
    expect(timers(PHONE_POLL_MS)).toHaveLength(0);
    expect(timers(1000)).toHaveLength(0);
    // the number itself never reaches the page
    expect(document.body.innerHTML).not.toContain("5555");
  });

  test("polling does not read while the page is hidden, and a hidden-to-visible change reads once", async () => {
    await mountPage();
    await click(button("Link my phone"));
    const before = reads().length;

    hidden = true;
    await advance(PHONE_POLL_MS, PHONE_POLL_MS);
    await advance(PHONE_POLL_MS, PHONE_POLL_MS);
    expect(reads()).toHaveLength(before);

    hidden = false;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
    });
    expect(reads()).toHaveLength(before + 2);
  });

  test("leaving the page stops every timer and every listener", async () => {
    await mountPage();
    await click(button("Link my phone"));
    expect(intervals.size).toBe(2);
    await act(async () => root?.unmount());
    root = null;
    expect(intervals.size).toBe(0);
    const before = calls.length;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
    });
    expect(calls).toHaveLength(before);
  });

  test("refreshes quietly when the window gets focus; a failed quiet refresh keeps what is on screen", async () => {
    await mountPage();
    expect(text(q("bbff-phone-status"))).toBe("No phone is linked.");
    rows[A] = linkedRow({ pin_hash: HASH });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(text(q("bbff-phone-status"))).toBe("Phone ending in …1234 is linked.");
    expect(text(q("bbff-phone-pin-status"))).toBe("A PIN is set.");
    expect(q("bbff-phone-loading")).toBeNull();

    readStatus = 500;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(q("bbff-phone-error")).toBeNull();
    expect(text(q("bbff-phone-status"))).toBe("Phone ending in …1234 is linked.");
  });

  test("Unlink asks first: Cancel sends nothing; confirming calls the Edge Function and the screen shows no phone", async () => {
    rows[A] = linkedRow({ pin_hash: HASH });
    await mountPage();
    expect(text(q("bbff-phone-status"))).toBe("Phone ending in …1234 is linked.");

    await click(button("Unlink"));
    expect(text(q("bbff-phone-unlink-confirm"))).toContain("Unlink this phone?");
    expect(fnCalls()).toHaveLength(0);
    await click(button("Cancel"));
    expect(q("bbff-phone-unlink-confirm")).toBeNull();
    expect(button("Unlink")).not.toBeNull();
    expect(fnCalls()).toHaveLength(0);

    await click(button("Unlink"));
    await click(button("Yes, unlink"));
    expect(fnCalls()).toHaveLength(1);
    expect(JSON.parse(fnCalls()[0]!.body!)).toEqual({ action: "unlink" });
    expect(fnCalls()[0]!.headers.Authorization).toBe("Bearer token-" + A);
    expect(text(q("bbff-phone-status"))).toBe("No phone is linked.");
    expect(button("Link my phone")).not.toBeNull();
    expect(rows[A]!.phone).toBeNull();
    // the PIN stays
    expect(text(q("bbff-phone-pin-status"))).toBe("A PIN is set.");
    expect(q("bbff-phone-action-error")).toBeNull();
  });

  test("a failed unlink keeps the phone shown and says why in a short message", async () => {
    rows[A] = linkedRow();
    await mountPage();
    fnStatus = 500;
    await click(button("Unlink"));
    await click(button("Yes, unlink"));
    expect(text(q("bbff-phone-action-error"))).toBe("The service had a problem. Try again.");
    expect(text(q("bbff-phone-status"))).toBe("Phone ending in …1234 is linked.");
    expect(rows[A]!.phone).toBe(PHONE);
  });

  test("Set PIN sends the PIN to the Edge Function only, clears the field, and never renders it", async () => {
    await mountPage();
    await typePin("4821");
    expect(pinInput().value).toBe("4821");
    expect(pinInput().type).toBe("password");
    expect(pinInput().getAttribute("autocomplete")).toBe("new-password");
    expect(pinInput().maxLength).toBe(6);

    const g = gate();
    fnGate = g.promise;
    await click(button("Set PIN"));
    // while the request is in flight the field is already empty and the PIN is nowhere on the page
    expect(pinInput().value).toBe("");
    expect(document.body.innerHTML).not.toContain("4821");
    expect(button("Saving...")).not.toBeNull();
    g.open();
    await flush();

    expect(fnCalls()).toHaveLength(1);
    expect(fnCalls()[0]!.method).toBe("POST");
    expect(fnCalls()[0]!.url.href).toBe(`${BASE}/functions/v1/bbff-phone`);
    expect(fnCalls()[0]!.headers.Authorization).toBe("Bearer token-" + A);
    expect(JSON.parse(fnCalls()[0]!.body!)).toEqual({ action: "set_pin", pin: "4821" });
    expect(fnCalls()[0]!.url.href).not.toContain("4821");
    expect(pinInput().value).toBe("");
    expect(text(q("bbff-phone-pin-saved"))).toBe("PIN saved.");
    expect(text(q("bbff-phone-pin-status"))).toBe("A PIN is set.");
    expect(button("Change PIN")).not.toBeNull();
    expect(button("Set PIN")).toBeNull();
    expect(document.body.innerHTML).not.toContain("4821");
    expect(document.body.innerHTML).not.toContain(HASH);
    expect(rows[A]!.pin_hash).toBe(HASH);
  });

  test("typing again hides the saved message; submitting with Enter works too", async () => {
    await mountPage();
    await typePin("123456");
    await act(async () => {
      pinInput().form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    });
    expect(fnCalls()).toHaveLength(1);
    expect(q("bbff-phone-pin-saved")).not.toBeNull();
    await typePin("1");
    expect(q("bbff-phone-pin-saved")).toBeNull();
  });

  test("a rejected PIN shows a short message, the field is cleared, and nothing says the PIN was saved", async () => {
    await mountPage();
    for (const [status, message] of [
      [429, "Too many tries. Wait a while and try again."],
      [400, "That was not accepted. Check it and try again."],
      [500, "The service had a problem. Try again."],
      [403, "You do not have access to this."],
    ] as const) {
      fnStatus = status;
      await typePin("4821");
      await click(button("Set PIN"));
      expect(text(q("bbff-phone-action-error"))).toBe(message);
      expect(pinInput().value).toBe("");
      expect(q("bbff-phone-pin-saved")).toBeNull();
      expect(text(q("bbff-phone-pin-status"))).toBe("No PIN is set yet.");
      expect(document.body.innerHTML).not.toContain("4821");
    }
    expect(rows[A]?.pin_hash).toBeUndefined();
  });

  test("an invalid PIN gets a field message and sends nothing; the message goes away when typing", async () => {
    await mountPage();
    for (const bad of ["", "12", "123", "abcd", "12a4", "1234567", "12 34"]) {
      await typePin(bad);
      await click(button("Set PIN"));
      expect(text(q("bbff-phone-pin-invalid"))).toBe("The PIN must be 4 to 6 digits.");
      expect(pinInput().getAttribute("aria-invalid")).toBe("true");
      expect(fnCalls()).toHaveLength(0);
      await typePin("1");
      expect(q("bbff-phone-pin-invalid")).toBeNull();
    }
  });

  test("a locked PIN says so; saving a new PIN unlocks it", async () => {
    rows[A] = linkedRow({ pin_hash: HASH, pin_locked: true, pin_fail_count: 10 });
    await mountPage();
    expect(text(q("bbff-phone-pin-status"))).toBe("PIN locked after too many wrong tries; setting a new PIN unlocks it.");
    expect(button("Change PIN")).not.toBeNull();
    await typePin("2468");
    await click(button("Change PIN"));
    expect(text(q("bbff-phone-pin-status"))).toBe("A PIN is set.");
    expect(rows[A]!.pin_locked).toBe(false);
    // a refresh agrees
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(text(q("bbff-phone-pin-status"))).toBe("A PIN is set.");
  });

  test("nothing sensitive is rendered or requested: only the last digits, no number, no hash, no pin_hash in any select; nothing is logged", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m));
    try {
      rows[A] = linkedRow({ pin_hash: HASH, phone_link_code: null });
      await mountPage();
      await typePin("4821");
      await click(button("Change PIN"));
      await click(button("Unlink"));
      await click(button("Cancel"));
      const html = document.body.innerHTML + page();
      for (const secret of [PHONE, "5555", "555-1234", HASH, "00112233", "pin_hash", "4821"]) expect(html).not.toContain(secret);
      expect(html).toContain("…1234");
      for (const read of reads()) expect(read.url.searchParams.get("select")).not.toContain("pin_hash");
      for (const call of calls) expect(call.url.href).not.toContain("4821");
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("a failed load shows a short message and Try again reloads it", async () => {
    rows[A] = linkedRow();
    readStatus = 500;
    await mountPage();
    expect(text(q("bbff-phone-error"))).toContain("The service had a problem. Try again.");
    expect(q("bbff-phone-link-section")).toBeNull();
    readStatus = 200;
    await click(button("Try again"));
    expect(q("bbff-phone-error")).toBeNull();
    expect(text(q("bbff-phone-status"))).toBe("Phone ending in …1234 is linked.");

    readFails = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(q("bbff-phone-error")).toBeNull(); // a quiet refresh keeps the screen
  });

  test("typed errors read as short messages: offline, forbidden, signed out", async () => {
    readFails = true;
    await mountPage();
    expect(text(q("bbff-phone-error"))).toContain("Could not reach the service. Check your connection.");
    readFails = false;
    readStatus = 403;
    await click(button("Try again"));
    expect(text(q("bbff-phone-error"))).toContain("You do not have access to this.");
    desktopSession = null;
    await act(async () => {
      await getSharedAccessTokenProvider().signOut();
      await settle();
    });
    expect(text(q("bbff-phone-error"))).toContain("Please sign in again.");
  });

  test("a different signed-in user gets a cleared, reloaded screen; a token refresh for the same user changes nothing", async () => {
    rows[A] = linkedRow({ pin_hash: HASH });
    rows[B] = { user_id: B };
    await mountPage();
    expect(text(q("bbff-phone-status"))).toBe("Phone ending in …1234 is linked.");
    const before = reads().length;

    await act(async () => {
      await getSharedAccessTokenProvider().setSession({ ...session(A), accessToken: "token-" + A });
      await settle();
    });
    expect(reads()).toHaveLength(before);

    await act(async () => {
      await getSharedAccessTokenProvider().setSession(session(B));
      await settle();
    });
    expect(text(q("bbff-phone-status"))).toBe("No phone is linked.");
    expect(text(q("bbff-phone-pin-status"))).toBe("No PIN is set yet.");
    expect(page()).not.toContain("1234");
    expect(reads().at(-1)!.headers.Authorization).toBe("Bearer token-" + B);
  });

  test("a code requested for one user is not shown to the next user if they sign in while it is in flight", async () => {
    rows[B] = { user_id: B };
    await mountPage();
    const g = gate();
    fnGate = g.promise;
    await click(button("Link my phone")); // the request waits at the gate
    expect(fnCalls()).toHaveLength(1);
    await act(async () => {
      await getSharedAccessTokenProvider().setSession(session(B));
      await settle();
    });
    fnGate = null;
    g.open();
    await flush();
    expect(q("bbff-phone-code")).toBeNull();
    expect(page()).not.toContain("046213");
    expect(text(q("bbff-phone-status"))).toBe("No phone is linked.");
  });
});

describe("registration", () => {
  test("the section is a settings-only feature: in the settings lists in BBFF builds, in no page list", () => {
    const entry = features.listBbffFeatures().find((feature) => feature.id === "phone")!;
    expect(entry.sidebar).toBe("none");
    expect(entry.settingsSection.id).toBe("bbff-phone");
    expect(entry.titleKey).toBe("bbff_feature.phone.title");
    expect(entry.settingsSection.titleKey).toBe("bbff_feature.phone.title");
    expect(t("bbff_feature.phone.title")).toBe("Phone calls");
    expect(t(entry.settingsSection.descriptionKey)).not.toBe(entry.settingsSection.descriptionKey);

    expect(features.bbffFeatureSettingsTabs()).toContain("bbff-phone");
    expect(features.findBbffFeatureSettings("bbff-phone")?.feature).toBe(entry);
    expect(features.bbffSidebarFeatures().map((feature) => feature.id)).not.toContain("phone");
    expect(features.enabledBbffFeatures().map((feature) => feature.id)).not.toContain("phone");
    expect(features.bbffFeatureRoutePaths().join(" ")).not.toContain("phone");
    for (const path of ["/phone", "/phone/x", "/undefined", "/", "/settings/bbff-phone"]) {
      expect(features.findBbffFeatureForPath(path)).toBeNull();
    }
  });

  test("when isBbffManagedBuild() is false the section is in no settings list and cannot be found", () => {
    installWorld({ bbff: false });
    expect(features.bbffFeatureSettingsTabs()).toEqual([]);
    expect(features.bbffFeatureSettingsTabs()).not.toContain("bbff-phone");
    expect(features.findBbffFeatureSettings("bbff-phone")).toBeNull();
    expect(features.bbffSidebarFeatures()).toEqual([]);
    expect(features.bbffFeatureRoutePaths()).toEqual([]);
    expect(features.enabledBbffFeatures()).toEqual([]);
    // the descriptor itself still exists in the shipped list; only visibility is gated
    expect(features.listBbffFeatures().some((feature) => feature.id === "phone")).toBe(true);
  });
});

describe("formatCountdown", () => {
  test("m:ss, rounded up, never negative", () => {
    expect(formatCountdown(600_000)).toBe("10:00");
    expect(formatCountdown(599_001)).toBe("10:00");
    expect(formatCountdown(599_000)).toBe("9:59");
    expect(formatCountdown(61_000)).toBe("1:01");
    expect(formatCountdown(1)).toBe("0:01");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5000)).toBe("0:00");
  });
});
