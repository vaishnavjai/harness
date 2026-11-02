/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import { BbffDataError } from "../src/app/lib/bbff-data";
import { isBbffManagedBuild } from "../src/app/lib/bbff-mode";
import {
  bbffFeatureRoutePaths,
  bbffSidebarFeatures,
} from "../src/react-app/shell/bbff-features";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import type { EventRow } from "../src/app/lib/calendar/view";
import type { CalendarPerson } from "../src/app/lib/calendar/store";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) {
  GlobalRegistrator.register({ url: "http://localhost/" });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// react-dom decides at load time whether the DOM has `input` events, so it must load after DOM exists.
const { createRoot } = await import("react-dom/client");
const { CalendarPage } = await import("../src/react-app/domains/calendar/calendar-page");

const BASE = "https://fake-project.supabase.test";
const originalWindow = globalThis.window;

function stubDistribution(bbff = true) {
  (window as unknown as { __HARNESS_ELECTRON__: unknown }).__HARNESS_ELECTRON__ = {
    meta: {
      distribution: {
        flavor: "enterprise",
        appName: "BBFF Desktop",
        supabaseUrl: bbff ? BASE : "",
        supabaseAnonKey: bbff ? "fake-anon-key" : "",
      },
    },
  };
}

afterAll(async () => {
  delete (window as unknown as { __HARNESS_ELECTRON__?: unknown }).__HARNESS_ELECTRON__;
  if (registeredDom) await GlobalRegistrator.unregister();
});

function sessionFor(userId: string, token: string): SupabaseSession {
  return {
    accessToken: token,
    refreshToken: `refresh-${userId}`,
    expiresAt: 4_000_000_000,
    user: { id: userId, email: `${userId}@example.test` },
  };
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

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const CAL_A = "11111111-1111-4111-8111-111111111111";
const CAL_B = "22222222-2222-4222-8222-222222222222";
const EV_A = "33333333-3333-4333-8333-333333333333";
const EV_B = "44444444-4444-4444-8444-444444444444";

function createBackend(initial?: {
  timezone?: string | null;
  hasDefault?: boolean;
  calendars?: Array<{ id: string; owner_id: string; name: string; color: string; kind: "native" | "ics"; is_default: boolean }>;
  members?: Array<{ calendar_id: string; user_id: string; role: "viewer" | "editor" }>;
  events?: EventRow[];
  reminders?: Array<{ id: string; message: string | null; reminder_type: string; fire_at: string; active: boolean }>;
  people?: CalendarPerson[];
  failStatus?: number;
}) {
  const calls: Call[] = [];
  let userTimezone: string | null = initial?.timezone !== undefined ? initial.timezone : null;
  const calendars = initial?.calendars ? [...initial.calendars] : [];
  const members = initial?.members ? [...initial.members] : [];
  let events = initial?.events ? [...initial.events] : [];
  const reminders = initial?.reminders ? [...initial.reminders] : [];
  const people = initial?.people ? [...initial.people] : [];
  let failStatus = initial?.failStatus ?? null;

  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({
      url,
      method,
      headers: { ...(init?.headers as Record<string, string>) },
      body,
    });

    if (failStatus) {
      return new Response(JSON.stringify({ message: "Mock error" }), { status: failStatus, headers: { "Content-Type": "application/json" } });
    }

    const parsedUrl = new URL(url);
    const path = parsedUrl.pathname;

    // user_settings
    if (path === "/rest/v1/user_settings") {
      if (method === "GET") {
        return json(userTimezone ? [{ timezone: userTimezone }] : []);
      }
      if (method === "POST") {
        const payload = JSON.parse(body || "{}");
        if (payload.timezone) userTimezone = payload.timezone;
        return json([{ user_id: payload.user_id, timezone: userTimezone }]);
      }
    }

    // calendars
    if (path === "/rest/v1/calendars") {
      if (method === "GET") {
        const isDefaultFilter = parsedUrl.searchParams.get("is_default");
        if (isDefaultFilter === "eq.true") {
          if (initial?.hasDefault) return json([{ id: "mock-default" }]);
          const def = calendars.find((c) => c.is_default);
          return json(def ? [def] : []);
        }
        return json(calendars);
      }
      if (method === "POST") {
        const payload = JSON.parse(body || "{}");
        const newCal = {
          id: payload.id || `11111111-1111-4111-8111-${String(calendars.length + 1).padStart(12, "0")}`,
          owner_id: payload.owner_id || "user-a",
          name: payload.name,
          color: payload.color || "emerald",
          kind: payload.kind || "native",
          is_default: !!payload.is_default,
        };
        calendars.push(newCal);
        return json([newCal]);
      }
      if (method === "PATCH") {
        const idFilter = parsedUrl.searchParams.get("id");
        const id = idFilter?.replace("eq.", "");
        const payload = JSON.parse(body || "{}");
        const cal = calendars.find((c) => c.id === id);
        if (cal) {
          if (payload.name) cal.name = payload.name;
          if (payload.color) cal.color = payload.color;
        }
        return json([cal]);
      }
      if (method === "DELETE") {
        const idFilter = parsedUrl.searchParams.get("id");
        const id = idFilter?.replace("eq.", "");
        const idx = calendars.findIndex((c) => c.id === id);
        if (idx >= 0) calendars.splice(idx, 1);
        return json([]);
      }
    }

    // calendar_members
    if (path === "/rest/v1/calendar_members") {
      if (method === "GET") {
        return json(members);
      }
      if (method === "PATCH") {
        const calId = parsedUrl.searchParams.get("calendar_id")?.replace("eq.", "");
        const userId = parsedUrl.searchParams.get("user_id")?.replace("eq.", "");
        const payload = JSON.parse(body || "{}");
        const m = members.find((x) => x.calendar_id === calId && x.user_id === userId);
        if (m && payload.role) m.role = payload.role;
        return json([m]);
      }
      if (method === "DELETE") {
        const calId = parsedUrl.searchParams.get("calendar_id")?.replace("eq.", "");
        const userId = parsedUrl.searchParams.get("user_id")?.replace("eq.", "");
        const idx = members.findIndex((x) => x.calendar_id === calId && x.user_id === userId);
        if (idx >= 0) members.splice(idx, 1);
        return json([]);
      }
    }

    // calendar_events
    if (path === "/rest/v1/calendar_events") {
      if (method === "GET") {
        return json(events);
      }
      if (method === "POST") {
        const payload = JSON.parse(body || "{}");
        const newEv: EventRow = {
          id: payload.id || `33333333-3333-4333-8333-${String(events.length + 1).padStart(12, "0")}`,
          calendar_id: payload.calendar_id,
          title: payload.title,
          notes: payload.notes || null,
          location: payload.location || null,
          starts_at: payload.starts_at,
          ends_at: payload.ends_at,
          all_day: !!payload.all_day,
          timezone: payload.timezone,
          rrule: payload.rrule || null,
        };
        events.push(newEv);
        return json([newEv]);
      }
      if (method === "PATCH") {
        const idFilter = parsedUrl.searchParams.get("id");
        const id = idFilter?.replace("eq.", "");
        const payload = JSON.parse(body || "{}");
        const ev = events.find((e) => e.id === id);
        if (ev) {
          Object.assign(ev, payload);
        }
        return json([ev]);
      }
      if (method === "DELETE") {
        const idFilter = parsedUrl.searchParams.get("id");
        const id = idFilter?.replace("eq.", "");
        events = events.filter((e) => e.id !== id);
        return json([]);
      }
    }

    // reminders
    if (path === "/rest/v1/reminders") {
      return json(reminders.filter((r) => r.active));
    }

    // rpc
    if (path === "/rest/v1/rpc/calendar_people") {
      return json(people);
    }
    if (path === "/rest/v1/rpc/share_calendar") {
      return json(null);
    }

    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  return {
    impl,
    calls,
    setFailStatus(s: number | null) {
      failStatus = s;
    },
    getEvents: () => events,
    getCalendars: () => calendars,
    getUserTimezone: () => userTimezone,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  stubDistribution(true);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  globalThis.fetch = originalWindow.fetch;
});

const settle = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
};

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);

function setValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = Object.getPrototypeOf(input);
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  desc?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("Calendar screen", () => {
  test("renders the month for a fixed today (inject the clock; no real time)", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const backend = createBackend({
      timezone: "UTC",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    const monthLabel = byTestId("calendar-month-label");
    expect(monthLabel?.textContent).toBe("November 2026");

    // Day 15 should have the today styling (bg-primary class)
    const todayCell = container.querySelector('[data-testid="calendar-day-cell"][data-day="2026-11-15"]');
    expect(todayCell).not.toBeNull();
    const badge = todayCell?.querySelector(".bg-primary");
    expect(badge?.textContent?.trim()).toBe("15");
  });

  test("shows an event on the right day", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const ev: EventRow = {
      id: EV_A,
      calendar_id: CAL_A,
      title: "Doctor Appointment",
      notes: null,
      location: "Clinic",
      starts_at: "2026-11-10T14:00:00.000Z",
      ends_at: "2026-11-10T15:00:00.000Z",
      all_day: false,
      timezone: "UTC",
      rrule: null,
    };
    const backend = createBackend({
      timezone: "UTC",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
      events: [ev],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    const cell = container.querySelector('[data-testid="calendar-day-cell"][data-day="2026-11-10"]');
    expect(cell?.textContent).toContain("Doctor Appointment");

    // Click cell to view agenda
    await act(async () => {
      (cell as HTMLButtonElement).click();
    });
    await settle();

    const agenda = byTestId("calendar-agenda");
    expect(agenda?.textContent).toContain("Doctor Appointment");
    expect(agenda?.textContent).toContain("Clinic");
  });

  test("a recurring event on each occurrence day", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const recurringEv: EventRow = {
      id: EV_A,
      calendar_id: CAL_A,
      title: "Daily Standup",
      notes: null,
      location: null,
      starts_at: "2026-11-05T09:00:00.000Z",
      ends_at: "2026-11-05T09:30:00.000Z",
      all_day: false,
      timezone: "UTC",
      rrule: "FREQ=DAILY;COUNT=3",
    };
    const backend = createBackend({
      timezone: "UTC",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
      events: [recurringEv],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    expect(container.querySelector('[data-day="2026-11-05"]')?.textContent).toContain("Daily Standup");
    expect(container.querySelector('[data-day="2026-11-06"]')?.textContent).toContain("Daily Standup");
    expect(container.querySelector('[data-day="2026-11-07"]')?.textContent).toContain("Daily Standup");
    expect(container.querySelector('[data-day="2026-11-08"]')?.textContent).not.toContain("Daily Standup");
  });

  test("an all-day event", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const allDayEv: EventRow = {
      id: EV_A,
      calendar_id: CAL_A,
      title: "Company Holiday",
      notes: null,
      location: null,
      starts_at: "2026-11-12T00:00:00.000Z",
      ends_at: "2026-11-13T00:00:00.000Z",
      all_day: true,
      timezone: "UTC",
      rrule: null,
    };
    const backend = createBackend({
      timezone: "UTC",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
      events: [allDayEv],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    const cell = container.querySelector('[data-day="2026-11-12"]');
    expect(cell?.textContent).toContain("Company Holiday");

    // Click to verify agenda
    await act(async () => {
      (cell as HTMLButtonElement).click();
    });
    await settle();

    const item = byTestId("calendar-agenda-item");
    expect(item?.textContent).toContain("Company Holiday");
    expect(item?.textContent).toContain("All day");
  });

  test("creating an event calls the store with the right row (calendar id, UTC start/end computed from wall-clock fields and timezone, rrule)", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const backend = createBackend({
      timezone: "America/New_York",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    // Click + New event
    const newEventBtn = byTestId("calendar-new-event-btn") as HTMLButtonElement;
    await act(async () => {
      newEventBtn.click();
    });
    await settle();

    const formModal = container.querySelector('[role="dialog"]');
    expect(formModal).not.toBeNull();

    // Fill in event form
    setValue(formModal!.querySelector('input[name="title"]') as HTMLInputElement, "Sprint Planning");
    setValue(formModal!.querySelector('input[name="start_date"]') as HTMLInputElement, "2026-11-20");
    setValue(formModal!.querySelector('input[name="end_date"]') as HTMLInputElement, "2026-11-20");
    setValue(formModal!.querySelector('input[name="start_time"]') as HTMLInputElement, "14:00");
    setValue(formModal!.querySelector('input[name="end_time"]') as HTMLInputElement, "15:00");
    setValue(formModal!.querySelector('input[name="timezone"]') as HTMLInputElement, "America/New_York");

    // Submit form
    const saveBtn = [...formModal!.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save");
    await act(async () => {
      saveBtn?.click();
    });
    await settle();

    // Verify POST call to calendar_events
    const postCall = backend.calls.find((c) => c.url.includes("/calendar_events") && c.method === "POST");
    expect(postCall).toBeDefined();
    const body = JSON.parse(postCall!.body!);
    expect(body.calendar_id).toBe(CAL_A);
    expect(body.title).toBe("Sprint Planning");
    expect(body.timezone).toBe("America/New_York");
    // 2026-11-20 14:00 in America/New_York (UTC-5) -> 19:00 UTC
    expect(body.starts_at).toBe("2026-11-20T19:00:00.000Z");
    expect(body.ends_at).toBe("2026-11-20T20:00:00.000Z");
  });

  test("editing and deleting send a filtered request by id", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const ev: EventRow = {
      id: EV_A,
      calendar_id: CAL_A,
      title: "Initial Title",
      notes: null,
      location: null,
      starts_at: "2026-11-15T10:00:00.000Z",
      ends_at: "2026-11-15T11:00:00.000Z",
      all_day: false,
      timezone: "UTC",
      rrule: null,
    };
    const backend = createBackend({
      timezone: "UTC",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
      events: [ev],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    // Click Edit on the event in agenda
    const editBtn = byTestId(`calendar-edit-event-btn-${EV_A}`) as HTMLButtonElement;
    await act(async () => {
      editBtn.click();
    });
    await settle();

    let modal = container.querySelector('[role="dialog"]')!;
    setValue(modal.querySelector('input[name="title"]') as HTMLInputElement, "Updated Title");
    const saveBtn = [...modal.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save");
    await act(async () => {
      saveBtn?.click();
    });
    await settle();

    // Inspect PATCH call
    const patchCall = backend.calls.find((c) => c.url.includes("/calendar_events") && c.method === "PATCH");
    expect(patchCall).toBeDefined();
    expect(new URL(patchCall!.url).searchParams.get("id")).toBe(`eq.${EV_A}`);
    expect(JSON.parse(patchCall!.body!).title).toBe("Updated Title");

    // Open Edit again and Delete
    const editBtnAgain = byTestId(`calendar-edit-event-btn-${EV_A}`) as HTMLButtonElement;
    await act(async () => {
      editBtnAgain.click();
    });
    await settle();

    modal = container.querySelector('[role="dialog"]')!;
    window.confirm = () => true;
    const deleteBtn = [...modal.querySelectorAll("button")].find((b) => b.textContent?.includes("Delete"));
    await act(async () => {
      deleteBtn?.click();
    });
    await settle();

    // Inspect DELETE call
    const deleteCall = backend.calls.find((c) => c.url.includes("/calendar_events") && c.method === "DELETE");
    expect(deleteCall).toBeDefined();
    expect(new URL(deleteCall!.url).searchParams.get("id")).toBe(`eq.${EV_A}`);
  });

  test("a viewer sees no edit controls and cannot submit", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const ev: EventRow = {
      id: EV_B,
      calendar_id: CAL_B,
      title: "Shared View-Only Event",
      notes: null,
      location: null,
      starts_at: "2026-11-15T10:00:00.000Z",
      ends_at: "2026-11-15T11:00:00.000Z",
      all_day: false,
      timezone: "UTC",
      rrule: null,
    };
    const backend = createBackend({
      timezone: "UTC",
      hasDefault: true,
      calendars: [
        { id: CAL_B, owner_id: "user-other", name: "Team Public", color: "sky", kind: "native", is_default: false },
      ],
      members: [{ calendar_id: CAL_B, user_id: "user-a", role: "viewer" }],
      events: [ev],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    // Since the only calendar is viewer role, "+ New event" must NOT be rendered
    expect(byTestId("calendar-new-event-btn")).toBeNull();

    // In agenda, the event should NOT have an Edit button
    expect(byTestId(`calendar-edit-event-btn-${EV_B}`)).toBeNull();

    // In sidebar rail, owner edit and share buttons must NOT exist; leave button should be there
    expect(container.querySelector(`[data-testid="calendar-share-btn-${CAL_B}"]`)).toBeNull();
    expect(container.querySelector(`[data-testid="calendar-edit-btn-${CAL_B}"]`)).toBeNull();
    expect(container.querySelector(`[data-testid="calendar-leave-btn-${CAL_B}"]`)).not.toBeNull();
  });

  test("month navigation requests the next month's range", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const backend = createBackend({
      timezone: "UTC",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    // Click next month
    const nextBtn = byTestId("calendar-next-month") as HTMLButtonElement;
    await act(async () => {
      nextBtn.click();
    });
    await settle();

    expect(byTestId("calendar-month-label")?.textContent).toBe("December 2026");

    // Check that calendar_events was queried for the December range
    const decCalls = backend.calls.filter((c) => c.url.includes("/calendar_events") && c.method === "GET");
    expect(decCalls.length).toBeGreaterThan(1);
    const lastCall = decCalls[decCalls.length - 1];
    const url = new URL(lastCall.url);
    // starts_at < January 2027 end of grid
    expect(url.searchParams.get("starts_at")).toContain("2027-01");
  });

  test("the first load with no calendars creates Personal exactly once", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const backend = createBackend({
      timezone: "UTC",
      calendars: [], // zero calendars
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    // Should insert Personal
    const insertCalls = backend.calls.filter((c) => c.url.includes("/calendars") && c.method === "POST");
    expect(insertCalls).toHaveLength(1);
    expect(JSON.parse(insertCalls[0].body!).name).toBe("Personal");

    // Navigate month
    const nextBtn = byTestId("calendar-next-month") as HTMLButtonElement;
    await act(async () => {
      nextBtn.click();
    });
    await settle();

    // Still exactly 1 insert call
    const insertCallsAfter = backend.calls.filter((c) => c.url.includes("/calendars") && c.method === "POST");
    expect(insertCallsAfter).toHaveLength(1);
  });

  test("sharing shows the same message for a known and an unknown email", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const backend = createBackend({
      timezone: "UTC",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
      people: [{ calendar_id: CAL_A, user_id: "user-known", email: "known@example.com", role: "viewer" }],
    });
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    // Click Share on CAL_A
    const shareBtn = byTestId(`calendar-share-btn-${CAL_A}`) as HTMLButtonElement;
    await act(async () => {
      shareBtn.click();
    });
    await settle();

    const modal = container.querySelector('[role="dialog"]')!;
    const emailInput = modal.querySelector('input[type="email"]') as HTMLInputElement;
    const submitBtn = [...modal.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Share");

    // Share with known email
    await act(async () => {
      setValue(emailInput, "known@example.com");
    });
    await act(async () => {
      submitBtn?.click();
    });
    await settle();

    expect(modal.textContent).toContain("If known@example.com has a BBFF account, they can now see this calendar.");

    // Share with unknown email
    await act(async () => {
      setValue(emailInput, "unknown@example.com");
    });
    await act(async () => {
      submitBtn?.click();
    });
    await settle();

    expect(modal.textContent).toContain("If unknown@example.com has a BBFF account, they can now see this calendar.");
  });

  test("the timezone is saved only when none is stored", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();

    // When none is stored
    const backendA = createBackend({
      timezone: null,
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
    });
    globalThis.fetch = backendA.impl;

    const tokensA = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokensA.provider, now: fixedNow }} />);
    });
    await settle();

    const saveTzCallsA = backendA.calls.filter((c) => c.url.includes("/user_settings") && c.method === "POST");
    expect(saveTzCallsA.length).toBeGreaterThanOrEqual(1);

    // Unmount and remount fresh for stored timezone check
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);

    // When timezone IS stored
    const backendB = createBackend({
      timezone: "America/Chicago",
      calendars: [{ id: CAL_A, owner_id: "user-a", name: "Personal", color: "emerald", kind: "native", is_default: true }],
    });
    globalThis.fetch = backendB.impl;

    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokensA.provider, now: fixedNow }} />);
    });
    await settle();

    const saveTzCallsB = backendB.calls.filter((c) => c.url.includes("/user_settings") && c.method === "POST");
    expect(saveTzCallsB).toHaveLength(0);
    expect(byTestId("calendar-tz-display")?.textContent).toBe("America/Chicago");
  });

  test("a BbffDataError of kind unauthorized/forbidden/network shows its message and the page stays usable", async () => {
    const fixedNow = new Date("2026-11-15T12:00:00Z").getTime();
    const backend = createBackend();
    globalThis.fetch = backend.impl;

    const tokens = fakeProvider(sessionFor("user-a", "token-a"));

    // Unauthorized (401)
    backend.setFailStatus(401);
    await act(async () => {
      root.render(<CalendarPage options={{ tokenProvider: tokens.provider, now: fixedNow }} />);
    });
    await settle();

    let errorBanner = byTestId("calendar-error");
    expect(errorBanner?.textContent).toContain("Please sign in again.");
    // Page stays usable: header and navigation are still present
    expect(byTestId("calendar-prev-month")).not.toBeNull();
    expect(byTestId("calendar-next-month")).not.toBeNull();

    // Forbidden (403)
    backend.setFailStatus(403);
    await act(async () => {
      (errorBanner?.querySelector("button") as HTMLButtonElement)?.click();
    });
    await settle();

    errorBanner = byTestId("calendar-error");
    expect(errorBanner?.textContent).toContain("You do not have access to this calendar.");

    // Network error
    backend.setFailStatus(null);
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    await act(async () => {
      (errorBanner?.querySelector("button") as HTMLButtonElement)?.click();
    });
    await settle();

    errorBanner = byTestId("calendar-error");
    expect(errorBanner?.textContent).toContain("Could not reach the calendar service. Check your connection.");
    expect(byTestId("calendar-month-label")).not.toBeNull();
  });

  test("with isBbffManagedBuild() false the feature does not appear in the registry sidebar/route list", () => {
    stubDistribution(false);
    expect(isBbffManagedBuild()).toBe(false);

    const sidebar = bbffSidebarFeatures();
    expect(sidebar.some((f) => f.id === "calendar")).toBe(false);

    const routes = bbffFeatureRoutePaths();
    expect(routes.some((r) => r.includes("calendar"))).toBe(false);
  });
});
