/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { act } from "react";
import type { Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { CalendarClock } from "lucide-react";

import * as realtime from "../src/app/lib/bbff-realtime";
import type { BbffTableSubscription } from "../src/app/lib/bbff-realtime";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const { toast } = await import("../src/components/ui/sonner");
const { getSharedAccessTokenProvider } = await import("../src/app/lib/bbff-session");
const { BbffReminderListener } = await import("../src/react-app/domains/reminders/bbff-reminder-listener");
const { BbffRemindersPage, formatReminderTime } = await import("../src/react-app/domains/reminders/bbff-reminders-page");
const { markReminderDone, REMINDER_POLL_MS } = await import("../src/react-app/domains/reminders/reminder-live");
const features = await import("../src/react-app/shell/bbff-features");

// ---- the world the production code reads from: distribution, desktop session store, fetch, WebSocket,
// ---- Notification, setInterval and the clock. Everything else (token provider, data client, realtime
// ---- client, detector, toasts) is the real code.

const BASE = "https://fake-project.supabase.test";
const NOW = Date.parse("2026-11-01T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

const original = {
  fetch: globalThis.fetch,
  WebSocket: (globalThis as any).WebSocket,
  Notification: (globalThis as any).Notification,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
};

function setGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

type Row = Record<string, any>;
type Call = { url: URL; method: string; headers: Record<string, string>; body?: string };

let desktopSession: SupabaseSession | null = null;
let db: Row[] = [];
let calls: Call[] = [];
let getGate: Promise<void> | null = null;
let patchGate: Promise<void> | null = null;
let getStatus = 200;
let getFails = false;
let patchStatus = 200;
let intervals = new Map<number, { fn: () => void; ms: number }>();
let sockets: FakeWebSocket[] = [];
let infos: { message: any; options: any }[] = [];
let errors: string[] = [];
let dismissed: unknown[] = [];

function session(userId: string): SupabaseSession {
  return { accessToken: `token-${userId}`, refreshToken: `refresh-${userId}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function dbRow(id: string, extra?: Row): Row {
  return {
    id,
    user_id: "user-a",
    reminder_type: "hydration",
    message: `drink water ${id}`,
    fire_at: iso(NOW + HOUR),
    recurrence: "none",
    active: true,
    last_fired_at: null,
    created_at: iso(NOW - 24 * HOUR),
    ...extra,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  calls.push({ url, method, headers: { ...(init?.headers as Record<string, string>) }, body: typeof init?.body === "string" ? init.body : undefined });
  if (!url.pathname.endsWith("/rest/v1/reminders")) return json({}, 404);
  if (method === "GET") {
    if (getGate) await getGate;
    if (getFails) throw new TypeError("offline");
    if (getStatus !== 200) return json({ message: "denied" }, getStatus);
    return json(db.filter((r) => `eq.${r.active}` === url.searchParams.get("active")).map((r) => ({ ...r })));
  }
  if (method === "PATCH") {
    if (patchGate) await patchGate;
    if (patchStatus !== 200) return json({ message: "failed" }, patchStatus);
    const id = url.searchParams.get("id")?.replace(/^eq\./, "");
    const target = db.find((r) => r.id === id);
    if (!target) return json([]);
    Object.assign(target, JSON.parse(String(init?.body)));
    return json([{ ...target }]);
  }
  return json({}, 405);
}

class FakeWebSocket {
  sent: Row[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {
    sockets.push(this);
    queueMicrotask(() => this.onopen?.({}));
  }
  send(data: string) {
    const message = JSON.parse(data);
    this.sent.push(message);
    if (message.event === "phx_join") {
      queueMicrotask(() => this.receive({ topic: message.topic, event: "phx_reply", ref: message.ref, payload: { status: "ok" } }));
    }
  }
  close() {
    this.closed = true;
  }
  receive(message: Row) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  /** A `postgres_changes` message for the reminders channel. */
  change(record: Row, type = "UPDATE") {
    this.receive({
      topic: "realtime:public:reminders",
      event: "postgres_changes",
      payload: { data: { type, schema: "public", table: "reminders", commit_timestamp: iso(Date.now()), record, old_record: { id: record.id } } },
    });
  }
  join() {
    return this.sent.find((m) => m.event === "phx_join");
  }
}

class FakeNotification {
  static permission: "default" | "granted" | "denied" = "default";
  static answer: "granted" | "denied" | "default" = "granted";
  static requested = 0;
  static instances: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  closed = false;
  constructor(readonly title: string, readonly options?: { body?: string; tag?: string }) {
    FakeNotification.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  static async requestPermission() {
    FakeNotification.requested++;
    FakeNotification.permission = FakeNotification.answer;
    return FakeNotification.answer;
  }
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
  window.localStorage.clear();
  desktopSession = session("user-a");
  db = [];
  calls = [];
  getGate = patchGate = null;
  getStatus = patchStatus = 200;
  getFails = false;
  intervals = new Map();
  sockets = [];
  infos = [];
  errors = [];
  dismissed = [];
  FakeNotification.permission = "default";
  FakeNotification.answer = "granted";
  FakeNotification.requested = 0;
  FakeNotification.instances = [];
  installWorld();
  setGlobal("fetch", fakeFetch);
  setGlobal("WebSocket", FakeWebSocket);
  setGlobal("Notification", FakeNotification);
  let nextTimer = 1000;
  setGlobal("setInterval", (fn: () => void, ms: number) => {
    intervals.set(++nextTimer, { fn, ms });
    return nextTimer;
  });
  setGlobal("clearInterval", (id: number) => {
    intervals.delete(id);
  });
  spyOn(toast, "info").mockImplementation(((message: unknown, options: unknown) => {
    infos.push({ message, options });
    return 1;
  }) as any);
  spyOn(toast, "error").mockImplementation(((message: unknown) => {
    errors.push(String(message));
    return 1;
  }) as any);
  spyOn(toast, "dismiss").mockImplementation(((id?: unknown) => {
    dismissed.push(id);
    return id as any;
  }) as any);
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
  (toast.info as any).mockRestore?.();
  (toast.error as any).mockRestore?.();
  (toast.dismiss as any).mockRestore?.();
  setGlobal("fetch", original.fetch);
  setGlobal("WebSocket", original.WebSocket);
  setGlobal("Notification", original.Notification);
  setGlobal("setInterval", original.setInterval);
  setGlobal("clearInterval", original.clearInterval);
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

let pathname = "";
function Where() {
  pathname = useLocation().pathname;
  return null;
}

async function mountListener() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={["/chat"]}>
        <BbffReminderListener />
        <Where />
      </MemoryRouter>,
    );
  });
  await flush();
}

async function mountPage() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<BbffRemindersPage />);
  });
  await flush();
}

/** One poll interval later: advance the clock and run the poll timer. */
async function pollTick() {
  setSystemTime(new Date(Date.now() + REMINDER_POLL_MS));
  await act(async () => {
    for (const timer of [...intervals.values()]) timer.fn();
    await settle();
  });
}

const reminderGets = () => calls.filter((c) => c.method === "GET");
const patches = () => calls.filter((c) => c.method === "PATCH");

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe("the live listener: start-up", () => {
  test("outside a BBFF build, or while signed out, nothing is subscribed, polled or scheduled", async () => {
    db = [dbRow("a")];
    installWorld({ bbff: false });
    await mountListener();
    expect(calls).toHaveLength(0);
    expect(sockets).toHaveLength(0);
    expect(intervals.size).toBe(0);
    expect(infos).toHaveLength(0);

    await act(async () => root!.unmount());
    installWorld({ bbff: true });
    desktopSession = null;
    await mountListener();
    expect(calls).toHaveLength(0);
    expect(sockets).toHaveLength(0);
    expect(intervals.size).toBe(0);
    expect(infos).toHaveLength(0);
  });

  test("start-up is silent: baseline poll, a user-filtered Realtime join, a 45 s poll timer, no toast, no permission request", async () => {
    db = [
      dbRow("fired", { active: false, fire_at: iso(NOW - HOUR), last_fired_at: iso(NOW - HOUR + 1000) }),
      dbRow("just-fired", { active: false, fire_at: iso(NOW - MIN), last_fired_at: iso(NOW - 10_000) }),
      dbRow("up"),
    ];
    await mountListener();

    expect(reminderGets().map((c) => c.url.searchParams.get("active")).sort()).toEqual(["eq.false", "eq.true"]);
    expect(reminderGets().every((c) => c.headers.Authorization === "Bearer token-user-a")).toBe(true);

    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe("wss://fake-project.supabase.test/realtime/v1/websocket?apikey=fake-anon-key&vsn=1.0.0");
    const join = sockets[0]!.join()!;
    expect(join.topic).toBe("realtime:public:reminders");
    expect(join.payload.config.postgres_changes).toEqual([{ event: "*", schema: "public", table: "reminders", filter: "user_id=eq.user-a" }]);
    expect(join.payload.access_token).toBe("token-user-a");

    expect([...intervals.values()].map((t) => t.ms)).toEqual([45_000]);
    expect(REMINDER_POLL_MS).toBe(45_000);

    expect(infos).toHaveLength(0);
    expect(FakeNotification.requested).toBe(0);
    expect(FakeNotification.instances).toHaveLength(0);
    expect(window.localStorage.getItem("bbff.reminders.last-seen:user-a")).toBe(String(NOW));
  });

  test("reminders that fired while the app was closed give ONE summary toast with a button that opens the list", async () => {
    window.localStorage.setItem("bbff.reminders.last-seen:user-a", String(NOW - 2 * HOUR));
    db = [
      dbRow("away-1", { active: false, last_fired_at: iso(NOW - 30 * MIN) }),
      dbRow("away-2", { active: false, last_fired_at: iso(NOW - HOUR) }),
      dbRow("before", { active: false, last_fired_at: iso(NOW - 5 * HOUR) }),
      dbRow("up"),
    ];
    await mountListener();

    expect(infos).toHaveLength(1);
    expect(infos[0]!.message).toBe("2 reminders fired while you were away");
    expect(infos[0]!.options.action.label).toBe("Open reminders");
    expect(FakeNotification.requested).toBe(0);
    expect(FakeNotification.instances).toHaveLength(0);

    expect(pathname).toBe("/chat");
    await act(async () => infos[0]!.options.action.onClick());
    expect(pathname).toBe("/scheduled/reminders");
  });

  test("one reminder fired away reads in the singular, and no earlier visit means no summary", async () => {
    window.localStorage.setItem("bbff.reminders.last-seen:user-a", String(NOW - 2 * HOUR));
    db = [dbRow("away-1", { active: false, last_fired_at: iso(NOW - 30 * MIN) })];
    await mountListener();
    expect(infos.map((i) => i.message)).toEqual(["1 reminder fired while you were away"]);

    await act(async () => root!.unmount());
    infos = [];
    window.localStorage.clear();
    await mountListener();
    expect(infos).toHaveLength(0);
  });
});

describe("the live listener: fires", () => {
  const DUE = "11111111-1111-4111-8111-111111111111";

  async function started(extra: Row[] = []) {
    db = [dbRow(DUE, { fire_at: iso(NOW - MIN), message: "take your tablet" }), ...extra];
    await mountListener();
    expect(infos).toHaveLength(0);
    return sockets[0]!;
  }

  function fired(row: Row, at = Date.now()): Row {
    return { ...row, active: false, last_fired_at: iso(at) };
  }

  test("a Realtime change shows one toast (message, type, Mark done, Dismiss) and one OS notification; permission is asked once, on the first fire", async () => {
    const socket = await started([dbRow("other", { fire_at: iso(NOW - MIN), message: "stretch", reminder_type: "workout" })]);
    expect(FakeNotification.requested).toBe(0);

    setSystemTime(new Date(NOW + 30_000));
    await act(async () => {
      socket.change(fired(db[0]!));
      await settle();
    });

    expect(infos).toHaveLength(1);
    expect(infos[0]!.message).toBe("take your tablet");
    expect(infos[0]!.options.description).toBe("hydration");
    expect(infos[0]!.options.id).toBe(`bbff-reminder-${DUE}`);
    expect(infos[0]!.options.action.label).toBe("Mark done");
    expect(infos[0]!.options.cancel.label).toBe("Dismiss");

    expect(FakeNotification.requested).toBe(1);
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]!.title).toBe("Hydration");
    expect(FakeNotification.instances[0]!.options?.body).toBe("take your tablet");

    // A second fire: permission is already granted, so it is not asked again.
    await act(async () => {
      socket.change(fired(db[1]!));
      await settle();
    });
    expect(infos).toHaveLength(2);
    expect(infos[1]!.message).toBe("stretch");
    expect(FakeNotification.requested).toBe(1);
    expect(FakeNotification.instances).toHaveLength(2);
  });

  test("clicking the OS notification focuses the window", async () => {
    const socket = await started();
    let focused = 0;
    (window as any).focus = () => {
      focused++;
    };
    await act(async () => {
      socket.change(fired(db[0]!));
      await settle();
    });
    const note = FakeNotification.instances[0]!;
    note.onclick?.();
    expect(focused).toBe(1);
    expect(note.closed).toBe(true);
  });

  test("a denied permission, or no Notification API at all, still shows the toast and asks for nothing", async () => {
    FakeNotification.permission = "denied";
    const socket = await started();
    await act(async () => {
      socket.change(fired(db[0]!));
      await settle();
    });
    expect(infos).toHaveLength(1);
    expect(FakeNotification.requested).toBe(0);
    expect(FakeNotification.instances).toHaveLength(0);

    await act(async () => root!.unmount());
    infos = [];
    setGlobal("Notification", undefined);
    db = [dbRow("x", { fire_at: iso(NOW - MIN) })];
    await mountListener();
    await act(async () => {
      sockets.at(-1)!.change(fired(db[0]!));
      await settle();
    });
    expect(infos).toHaveLength(1);
  });

  test("if the user dismisses the permission prompt, the toast is still shown, no notification appears and it is not asked again", async () => {
    FakeNotification.answer = "default";
    const socket = await started([dbRow("second", { fire_at: iso(NOW - MIN) })]);
    await act(async () => {
      socket.change(fired(db[0]!));
      await settle();
    });
    expect(infos).toHaveLength(1);
    expect(FakeNotification.requested).toBe(1);
    expect(FakeNotification.instances).toHaveLength(0);
    // Still undecided, but asked once already: the next fire does not ask again.
    await act(async () => {
      socket.change(fired(db[1]!));
      await settle();
    });
    expect(infos).toHaveLength(2);
    expect(FakeNotification.requested).toBe(1);
  });

  test("the same fire seen by Realtime and by polling is reported once, in either order", async () => {
    const socket = await started([dbRow("second", { fire_at: iso(NOW - MIN) }), dbRow("third", { fire_at: iso(NOW - MIN) })]);

    // Realtime first, then the poll sees the same row.
    setSystemTime(new Date(NOW + 10_000));
    const first = fired(db[0]!);
    await act(async () => {
      socket.change(first);
      await settle();
    });
    Object.assign(db[0]!, first);
    await pollTick();
    expect(infos).toHaveLength(1);

    // The poll first, then Realtime delivers the same change.
    Object.assign(db[1]!, fired(db[1]!));
    await pollTick();
    expect(infos).toHaveLength(2);
    await act(async () => {
      socket.change(db[1]!);
      await settle();
    });
    expect(infos).toHaveLength(2);
    expect(FakeNotification.instances).toHaveLength(2);
  });

  test("polling alone is enough: a fire with no Realtime message is found on the next tick and on window focus", async () => {
    await started([dbRow("second", { fire_at: iso(NOW - MIN) })]);
    expect(reminderGets()).toHaveLength(2);

    Object.assign(db[0]!, fired(db[0]!, NOW + 20_000));
    await pollTick();
    expect(reminderGets()).toHaveLength(4);
    expect(infos).toHaveLength(1);
    expect(infos[0]!.message).toBe("take your tablet");

    Object.assign(db[1]!, fired(db[1]!, NOW + 50_000));
    setSystemTime(new Date(NOW + 60_000));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(reminderGets()).toHaveLength(6);
    expect(infos).toHaveLength(2);
  });

  test("a Realtime status that flips between lost and live every second adds no reads beyond the 45 s poll", async () => {
    let spec: BbffTableSubscription | undefined;
    const subscribe = spyOn(realtime, "subscribeToTable").mockImplementation((next) => {
      spec = next;
      return () => {};
    });
    try {
      await mountListener();
      expect(spec).toBeDefined();
      const sessionMs = 600_000;
      for (let elapsed = 1_000; elapsed <= sessionMs; elapsed += 1_000) {
        setSystemTime(new Date(NOW + elapsed));
        const intervalDue = elapsed % REMINDER_POLL_MS === 0;
        await act(async () => {
          spec?.onStatus?.((elapsed / 1_000) % 2 === 1 ? "lost" : "live");
          if (intervalDue) for (const timer of [...intervals.values()]) timer.fn();
          await (intervalDue ? settle() : new Promise<void>((resolve) => setTimeout(resolve, 0)));
        });
      }
      await flush();
      const lists = reminderGets().length / 2;
      expect(lists).toBeLessThanOrEqual(1 + Math.floor(sessionMs / REMINDER_POLL_MS));
    } finally {
      subscribe.mockRestore();
    }
  }, 60_000);

  test("a recurring reminder fires again at its next occurrence", async () => {
    db = [dbRow(DUE, { recurrence: "daily", fire_at: iso(NOW - MIN), message: "walk" })];
    await mountListener();
    const day = 24 * HOUR;

    Object.assign(db[0]!, { last_fired_at: iso(NOW + 5000), fire_at: iso(NOW - MIN + day) });
    await pollTick();
    expect(infos).toHaveLength(1);

    setSystemTime(new Date(NOW + day));
    Object.assign(db[0]!, { last_fired_at: iso(NOW - MIN + day + 5000), fire_at: iso(NOW - MIN + 2 * day) });
    await pollTick();
    expect(infos).toHaveLength(2);
    expect(infos[1]!.options.id).toBe(infos[0]!.options.id);
  });

  test("a poll answer that was already on its way when a Realtime change arrived neither undoes it nor repeats the fire", async () => {
    const socket = await started();
    const hold = gate();
    getGate = hold.promise;
    setSystemTime(new Date(NOW + 10_000));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    // Realtime reports the retirement (no last_fired_at written) while the poll is still out.
    await act(async () => {
      socket.change({ ...db[0]!, active: false });
      await settle();
    });
    expect(infos).toHaveLength(1);

    // The poll is answered with the state from before the change (the server row is still active here).
    getGate = null;
    hold.open();
    await flush();
    expect(infos).toHaveLength(1);

    // The server catches up; the next poll agrees with Realtime and reports nothing new.
    db[0]!.active = false;
    await pollTick();
    expect(infos).toHaveLength(1);
  });

  test("a change that arrives before the baseline poll finishes is held and reported once afterwards", async () => {
    const hold = gate();
    getGate = hold.promise;
    db = [dbRow(DUE, { fire_at: iso(NOW - MIN) })];
    await mountListener();
    expect(sockets).toHaveLength(1);

    // The baseline request was answered with the state before the fire; the fire arrives over Realtime meanwhile.
    const before = db.map((r) => ({ ...r }));
    await act(async () => {
      sockets[0]!.change(fired(db[0]!, NOW + 5000));
      await settle();
    });
    expect(infos).toHaveLength(0);
    db = before;
    getGate = null;
    hold.open();
    await flush();
    expect(infos).toHaveLength(1);
    expect(infos[0]!.message).toBe(`drink water ${DUE}`);
  });

  test("rows of another user, or deleted rows, are ignored", async () => {
    const socket = await started();
    await act(async () => {
      socket.change(fired({ ...db[0]!, user_id: "user-b" }));
      socket.change({ id: DUE }, "DELETE");
      await settle();
    });
    expect(infos).toHaveLength(0);
  });

  test("Mark done on the toast sends a PATCH for that id with the user's token; its own echo is not a fire; a failure says why and undoes the patch", async () => {
    const socket = await started([dbRow("second", { fire_at: iso(NOW - MIN), message: "second one" })]);
    setSystemTime(new Date(NOW + 20_000));
    await act(async () => {
      socket.change(fired(db[0]!));
      socket.change(fired(db[1]!));
      await settle();
    });
    expect(infos).toHaveLength(2);

    await act(async () => {
      infos[0]!.options.action.onClick();
      await settle();
    });
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.url.searchParams.get("id")).toBe(`eq.${DUE}`);
    expect(JSON.parse(patches()[0]!.body!)).toEqual({ active: false });
    expect(patches()[0]!.headers.Authorization).toBe("Bearer token-user-a");
    expect(errors).toHaveLength(0);

    patchStatus = 500;
    await act(async () => {
      infos[1]!.options.action.onClick();
      await settle();
    });
    expect(patches()).toHaveLength(2);
    expect(errors).toEqual(["Could not mark that reminder done. The service had a problem. Try again."]);
  });

  test("marking a due reminder done on this device is silent when its change comes back, but the same change from elsewhere is a fire", async () => {
    const socket = await started([dbRow("elsewhere", { fire_at: iso(NOW - MIN) })]);
    // Neither reminder has a last_fired_at: the workflow has not touched them yet.
    await act(async () => {
      await markReminderDone(DUE);
      await settle();
    });
    expect(patches()).toHaveLength(1);
    await act(async () => {
      socket.change({ ...db[0]!, active: false });
      await settle();
    });
    expect(infos).toHaveLength(0);

    await act(async () => {
      socket.change({ ...db[1]!, active: false });
      await settle();
    });
    expect(infos).toHaveLength(1);

    // A failed "Mark done" gives the reminder back to the detector.
    db.push(dbRow("flaky", { fire_at: iso(NOW - MIN) }));
    await pollTick();
    patchStatus = 500;
    let failed = false;
    await act(async () => {
      await markReminderDone("flaky").catch(() => {
        failed = true;
      });
    });
    expect(failed).toBe(true);
    patchStatus = 200;
    await act(async () => {
      socket.change({ ...db[2]!, active: false });
      await settle();
    });
    expect(infos).toHaveLength(2);
  });
});

describe("the live listener: teardown", () => {
  test("signing out leaves the channel, stops the timer and the focus poll, and dismisses the reminder toasts", async () => {
    db = [dbRow("a", { fire_at: iso(NOW - MIN) })];
    await mountListener();
    const socket = sockets[0]!;
    await act(async () => {
      socket.change({ ...db[0]!, active: false, last_fired_at: iso(NOW + 1000) });
      await settle();
    });
    expect(infos).toHaveLength(1);
    expect(intervals.size).toBe(1);

    const before = calls.length;
    await act(async () => {
      await getSharedAccessTokenProvider().signOut();
      await settle();
    });
    expect(socket.sent.some((m) => m.event === "phx_leave" && m.topic === "realtime:public:reminders")).toBe(true);
    expect(socket.closed).toBe(true);
    expect(intervals.size).toBe(0);
    expect(dismissed).toContain("bbff-reminder-a");

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(calls.length).toBe(before);
    expect(sockets).toHaveLength(1);
  });

  test("a different user starts a fresh, silent run on their own channel; the earlier user's snapshot is gone", async () => {
    db = [dbRow("a", { fire_at: iso(NOW - MIN) })];
    await mountListener();
    setSystemTime(new Date(NOW + 2000));
    await act(async () => {
      sockets[0]!.change({ ...db[0]!, active: false, last_fired_at: iso(NOW + 1000) });
      await settle();
    });
    expect(infos).toHaveLength(1);

    // user-b has their own rows; user-a's reminder is not among them.
    db = [dbRow("b1", { user_id: "user-b", active: false, last_fired_at: iso(NOW - 3000) })];
    await act(async () => {
      await getSharedAccessTokenProvider().setSession(session("user-b"));
      await settle();
    });
    expect(sockets).toHaveLength(2);
    expect(sockets[0]!.closed).toBe(true);
    expect(sockets[1]!.join()!.payload.config.postgres_changes[0].filter).toBe("user_id=eq.user-b");
    expect(infos).toHaveLength(1);
    expect(intervals.size).toBe(1);
    expect(reminderGets().slice(-2).every((c) => c.headers.Authorization === "Bearer token-user-b")).toBe(true);

    // A row that belongs to user-a is dropped on user-b's channel.
    await act(async () => {
      sockets[1]!.change({ ...dbRow("a", { fire_at: iso(NOW - MIN) }), active: false, last_fired_at: iso(NOW + 2000) });
      await settle();
    });
    expect(infos).toHaveLength(1);

    // Back to user-a: the reminder that already fired is part of the silent baseline, not a new fire.
    db = [dbRow("a", { active: false, fire_at: iso(NOW - MIN), last_fired_at: iso(NOW + 1000) })];
    await act(async () => {
      await getSharedAccessTokenProvider().setSession(session("user-a"));
      await settle();
    });
    expect(sockets).toHaveLength(3);
    expect(infos).toHaveLength(1);
  });

  test("a token refresh for the same user changes nothing", async () => {
    db = [dbRow("a")];
    await mountListener();
    const gets = reminderGets().length;
    await act(async () => {
      await getSharedAccessTokenProvider().setSession({ ...session("user-a"), accessToken: "token-refreshed" });
      await settle();
    });
    expect(sockets).toHaveLength(1);
    expect(reminderGets()).toHaveLength(gets);
    expect(intervals.size).toBe(1);
  });

  test("unmounting stops everything", async () => {
    db = [dbRow("a")];
    await mountListener();
    expect(intervals.size).toBe(1);
    await act(async () => root!.unmount());
    expect(intervals.size).toBe(0);
    expect(sockets[0]!.closed).toBe(true);
  });

  test("the listener is mounted once in the app root, next to the gateway token sync", () => {
    const source = readFileSync(fileURLToPath(new URL("../src/react-app/shell/app-root.tsx", import.meta.url)), "utf8");
    expect(source.split("<BbffReminderListener />")).toHaveLength(2);
    expect(source).toContain("<BbffGatewayTokenSync />\n          <BbffReminderListener />");
  });
});

describe("the reminders screen", () => {
  const stretch = "11111111-1111-4111-8111-111111111111";
  const call = "22222222-2222-4222-8222-222222222222";
  const meds = "33333333-3333-4333-8333-333333333333";

  function seed() {
    db = [
      dbRow(call, { message: "call mum", reminder_type: "social", fire_at: iso(NOW + 3 * HOUR) }),
      dbRow(stretch, { message: "stretch", reminder_type: "workout", fire_at: iso(NOW + HOUR), recurrence: "daily" }),
      dbRow(meds, { message: "took meds", reminder_type: "medication", active: false, fire_at: iso(NOW - 2 * HOUR), last_fired_at: iso(NOW - 2 * HOUR + 3000) }),
    ];
  }

  const text = (el: Element | null | undefined) => el?.textContent ?? "";
  const rows = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)];
  const markDoneButton = (index: number) => rows("bbff-reminder-upcoming-row")[index]!.querySelector("button") as HTMLButtonElement;

  test("lists upcoming reminders by time with type, local time and recurrence, and a Recently fired section", async () => {
    seed();
    await mountPage();

    expect(text(document.querySelector("h1"))).toBe("Reminders");
    const upcoming = rows("bbff-reminder-upcoming-row");
    expect(upcoming).toHaveLength(2);
    expect(text(upcoming[0])).toContain("stretch");
    expect(text(upcoming[0])).toContain("workout");
    expect(text(upcoming[0])).toContain(formatReminderTime(NOW + HOUR));
    expect(text(upcoming[0])).toContain("Repeats daily");
    expect(text(upcoming[1])).toContain("call mum");
    expect(text(upcoming[1])).not.toContain("Repeats");
    expect(text(document.querySelector('[data-testid="bbff-reminders-upcoming"] h2'))).toBe("Upcoming (2)");

    const recent = rows("bbff-reminder-recent-row");
    expect(recent).toHaveLength(1);
    expect(text(recent[0])).toContain("took meds");
    expect(text(recent[0])).toContain(formatReminderTime(NOW - 2 * HOUR + 3000));
    expect(text(document.querySelector('[data-testid="bbff-reminders-recent"] h2'))).toBe("Recently fired");
    expect(recent[0]!.querySelector("button")).toBeNull();

    // Read through row-level security with the signed-in user's token.
    expect(reminderGets()).toHaveLength(2);
    expect(reminderGets().every((c) => c.headers.Authorization === "Bearer token-user-a" && c.headers.apikey === "fake-anon-key")).toBe(true);
  });

  test("shows a loading state, then an empty state when there is nothing", async () => {
    const hold = gate();
    getGate = hold.promise;
    await mountPage();
    expect(text(document.querySelector('[data-testid="bbff-reminders-loading"]'))).toBe("Loading your reminders...");
    getGate = null;
    hold.open();
    await flush();
    expect(document.querySelector('[data-testid="bbff-reminders-loading"]')).toBeNull();
    expect(text(document.querySelector('[data-testid="bbff-reminders-empty"]'))).toBe("No reminders yet. Ask your assistant to set one.");
  });

  test("typed errors become short messages with a working retry", async () => {
    seed();
    const cases: [() => void, string][] = [
      [() => { getStatus = 403; }, "You do not have access to your reminders."],
      [() => { getStatus = 401; }, "Please sign in again."],
      [() => { getStatus = 429; }, "Too many requests. Wait a moment and try again."],
      [() => { getStatus = 503; }, "The service had a problem. Try again."],
      [() => { getStatus = 200; getFails = true; }, "Could not reach the service. Check your connection."],
    ];
    for (const [arrange, message] of cases) {
      arrange();
      await mountPage();
      expect(text(document.querySelector('[data-testid="bbff-reminders-error"]'))).toContain(message);
      expect(rows("bbff-reminder-upcoming-row")).toHaveLength(0);
      await act(async () => root!.unmount());
      host!.remove();
      getStatus = 200;
      getFails = false;
    }

    getStatus = 403;
    await mountPage();
    getStatus = 200;
    const retry = document.querySelector('[data-testid="bbff-reminders-error"] button') as HTMLButtonElement;
    await act(async () => retry.click());
    await flush();
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(2);
  });

  test("Mark done moves the row at once, then sends a PATCH filtered by id with the user's token", async () => {
    seed();
    await mountPage();
    const hold = gate();
    patchGate = hold.promise;

    await act(async () => markDoneButton(0).click());
    // Optimistic: the request has not been answered yet, but the row is already out of Upcoming.
    expect(rows("bbff-reminder-upcoming-row").map(text).join("|")).not.toContain("stretch");
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(1);
    expect(rows("bbff-reminder-recent-row").map(text).join("|")).toContain("stretch");
    expect(patches()).toHaveLength(1);
    expect(patches()[0]!.url.searchParams.get("id")).toBe(`eq.${stretch}`);
    expect(JSON.parse(patches()[0]!.body!)).toEqual({ active: false });
    expect(patches()[0]!.headers.Authorization).toBe("Bearer token-user-a");

    patchGate = null;
    hold.open();
    await flush();
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(1);
    expect(rows("bbff-reminder-recent-row")).toHaveLength(2);
    expect(document.querySelector('[data-testid="bbff-reminders-action-error"]')).toBeNull();
    // The list was reloaded after the change and agrees with the server.
    expect(reminderGets().length).toBeGreaterThan(2);
  });

  test("a failed Mark done puts the row back and says why", async () => {
    seed();
    await mountPage();
    const hold = gate();
    patchGate = hold.promise;
    patchStatus = 500;

    await act(async () => markDoneButton(0).click());
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(1);

    patchGate = null;
    hold.open();
    await flush();
    const upcoming = rows("bbff-reminder-upcoming-row");
    expect(upcoming).toHaveLength(2);
    expect(text(upcoming[0])).toContain("stretch");
    expect(rows("bbff-reminder-recent-row")).toHaveLength(1);
    expect(text(document.querySelector('[data-testid="bbff-reminders-action-error"]'))).toBe(
      "Could not mark that reminder done. The service had a problem. Try again.",
    );
    expect(db.find((r) => r.id === stretch)!.active).toBe(true);
  });

  test("refreshes when the window gets focus and when the live listener reports a change", async () => {
    seed();
    await mountPage();
    expect(reminderGets()).toHaveLength(2);

    db.push(dbRow("44444444-4444-4444-8444-444444444444", { message: "added elsewhere", fire_at: iso(NOW + 5 * HOUR) }));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(reminderGets()).toHaveLength(4);
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(3);

    db.pop();
    await act(async () => {
      window.dispatchEvent(new Event("bbff-reminders-changed"));
      await settle();
    });
    expect(reminderGets()).toHaveLength(6);
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(2);
  });

  test("a failed quiet refresh keeps the list on screen", async () => {
    seed();
    await mountPage();
    getFails = true;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await settle();
    });
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(2);
    expect(document.querySelector('[data-testid="bbff-reminders-error"]')).toBeNull();
  });

  test("a different signed-in user gets a cleared, reloaded list", async () => {
    seed();
    await mountPage();
    expect(rows("bbff-reminder-upcoming-row")).toHaveLength(2);
    db = [dbRow("55555555-5555-4555-8555-555555555555", { user_id: "user-b", message: "only b" })];
    await act(async () => {
      await getSharedAccessTokenProvider().setSession(session("user-b"));
      await settle();
    });
    const upcoming = rows("bbff-reminder-upcoming-row");
    expect(upcoming).toHaveLength(1);
    expect(text(upcoming[0])).toContain("only b");
  });
});

describe("the reminders page inside the scheduled feature", () => {
  test("the Scheduled feature takes the slot after BBFFs with the CalendarClock icon in BBFF builds, and is absent everywhere else", () => {
    // Other features are registered too (the exact list is asserted in bbff-features.test.ts).
    const ids = features.listBbffFeatures().map((f) => f.id);
    expect(ids).toContain("scheduled");
    expect(ids).not.toContain("reminders");
    expect(ids.indexOf("personas")).toBeLessThan(ids.indexOf("scheduled"));
    const feature = features.listBbffFeatures().find((f) => f.id === "scheduled")!;
    expect(feature.path).toBe("/scheduled");
    expect(feature.titleKey).toBe("bbff_feature.scheduled.title");
    expect(feature.icon).toBe(CalendarClock);
    expect(feature.sidebar).toBe("primary");

    expect(features.bbffSidebarFeatures().map((f) => f.id)).toContain("scheduled");
    expect(features.bbffFeatureRoutePaths()).toContain("/scheduled/*");
    expect(features.bbffFeatureRedirects()).toContainEqual({ from: "/reminders", to: "/scheduled/reminders" });
    expect(features.findBbffFeatureForPath("/scheduled")?.id).toBe("scheduled");
    expect(features.findBbffFeatureForPath("/scheduled/reminders")?.id).toBe("scheduled");

    installWorld({ bbff: false });
    expect(features.bbffSidebarFeatures()).toEqual([]);
    expect(features.bbffFeatureRoutePaths()).toEqual([]);
    expect(features.bbffFeatureRedirects()).toEqual([]);
    expect(features.findBbffFeatureForPath("/scheduled")).toBeNull();
    expect(features.bbffFeatureSettingsTabs()).toEqual([]);
  });
});
