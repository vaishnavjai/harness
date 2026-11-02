import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import { BbffDataError, type BbffDataErrorKind } from "../src/app/lib/bbff-data";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import {
  REMINDER_CLOCK_SKEW_MS,
  REMINDER_LIST_CAP,
  buildSnapshot,
  createBbffRemindersApi,
  detectFires,
  firedSince,
  mapReminderRow,
  parseReminderTime,
  reminderErrorKey,
  sortReminders,
  type BbffReminder,
} from "../src/app/lib/reminders";
import { t } from "../src/i18n";

const NOW = Date.parse("2026-11-01T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const CONFIG = { supabaseUrl: "https://fake-project.supabase.test", supabaseAnonKey: "fake-anon-key" };

function reminder(id: string, extra?: Partial<BbffReminder>): BbffReminder {
  return {
    id,
    reminderType: "hydration",
    message: `drink water ${id}`,
    fireAt: NOW - HOUR,
    recurrence: "none",
    active: true,
    lastFiredAt: null,
    createdAt: NOW - DAY,
    ...extra,
  };
}

describe("mapReminderRow", () => {
  test("maps a database row and normalises the optional fields", () => {
    expect(
      mapReminderRow({
        id: " r-1 ",
        user_id: "u-1",
        reminder_type: " medication ",
        message: "take it",
        fire_at: "2026-11-01T12:00:00+00:00",
        recurrence: "weekly",
        active: true,
        last_fired_at: "2026-10-25T12:00:01Z",
        created_at: "2026-10-01T08:00:00Z",
      }),
    ).toEqual({
      id: "r-1",
      reminderType: "medication",
      message: "take it",
      fireAt: NOW,
      recurrence: "weekly",
      active: true,
      lastFiredAt: Date.parse("2026-10-25T12:00:01Z"),
      createdAt: Date.parse("2026-10-01T08:00:00Z"),
    });

    const sparse = mapReminderRow({ id: "r-2", fire_at: "2026-11-01T12:00:00Z", message: "  ", recurrence: "yearly", active: false });
    expect(sparse).toEqual({
      id: "r-2",
      reminderType: "reminder",
      message: null,
      fireAt: NOW,
      recurrence: "none",
      active: false,
      lastFiredAt: null,
      createdAt: null,
    });
  });

  test("rejects rows without an id or a readable fire_at, and accepts the Realtime timestamp and boolean spellings", () => {
    expect(mapReminderRow(null)).toBeNull();
    expect(mapReminderRow({})).toBeNull();
    expect(mapReminderRow({ id: "r", fire_at: "soon" })).toBeNull();
    expect(mapReminderRow({ fire_at: "2026-11-01T12:00:00Z" })).toBeNull();
    expect(parseReminderTime("2026-11-01 12:00:00+00")).toBe(NOW);
    expect(parseReminderTime("2026-11-01 12:00:00+00:00")).toBe(NOW);
    expect(parseReminderTime(12345)).toBeNull();
    expect(mapReminderRow({ id: "r", fire_at: "2026-11-01T12:00:00Z", active: "f" })?.active).toBe(false);
    expect(mapReminderRow({ id: "r", fire_at: "2026-11-01T12:00:00Z", active: "false" })?.active).toBe(false);
    // A missing flag must not look like a retirement.
    expect(mapReminderRow({ id: "r", fire_at: "2026-11-01T12:00:00Z" })?.active).toBe(true);
  });
});

describe("detectFires", () => {
  test("a new fire (last_fired_at moves forward) is reported once, and not again when the same row is seen again", () => {
    const before = buildSnapshot([reminder("a", { fireAt: NOW - 5 * MIN })]);
    const fired = reminder("a", { fireAt: NOW - 5 * MIN, lastFiredAt: NOW - 4 * MIN });

    const first = detectFires(before, [fired], NOW);
    expect(first.fired).toEqual([fired]);

    const again = detectFires(first.snapshot, [fired], NOW + MIN);
    expect(again.fired).toEqual([]);
    expect(detectFires(again.snapshot, [fired, fired], NOW + 2 * MIN).fired).toEqual([]);

    // The input snapshot is never mutated.
    expect(before.get("a")?.lastFiredAt).toBeNull();
  });

  test("the same id + last_fired_at is reported at most once within one call", () => {
    const before = buildSnapshot([reminder("a")]);
    const fired = reminder("a", { lastFiredAt: NOW - MIN });
    expect(detectFires(before, [fired, { ...fired }], NOW).fired).toHaveLength(1);
  });

  test("baseline is silent: old fires on an empty snapshot are not reported, and a snapshot built from rows never notifies", () => {
    const old = reminder("old", { active: false, lastFiredAt: NOW - 3 * DAY });
    expect(detectFires(new Map(), [old, reminder("upcoming", { fireAt: NOW + HOUR })], NOW).fired).toEqual([]);

    const baseline = buildSnapshot([reminder("just", { active: false, lastFiredAt: NOW - 10_000 })]);
    // Looking at the very same rows again reports nothing.
    expect(detectFires(baseline, [reminder("just", { active: false, lastFiredAt: NOW - 10_000 })], NOW).fired).toEqual([]);
  });

  test("a row first seen with a very recent last_fired_at (created and fired between two looks) is reported", () => {
    const fresh = reminder("fresh", { active: false, lastFiredAt: NOW - 30_000 });
    expect(detectFires(new Map(), [fresh], NOW).fired).toEqual([fresh]);
    expect(detectFires(new Map(), [reminder("stale", { active: false, lastFiredAt: NOW - 10 * MIN })], NOW).fired).toEqual([]);
  });

  test("one-shot retire: active -> inactive while due counts, with or without last_fired_at, but only once", () => {
    const due = reminder("once", { fireAt: NOW - MIN });
    const before = buildSnapshot([due]);

    // Retired with no last_fired_at written.
    const retired = { ...due, active: false };
    const first = detectFires(before, [retired], NOW);
    expect(first.fired).toEqual([retired]);
    expect(detectFires(first.snapshot, [retired], NOW + MIN).fired).toEqual([]);

    // last_fired_at written first, then active=false in a second update: one fire, not two.
    const stamped = { ...due, lastFiredAt: NOW };
    const step1 = detectFires(before, [stamped], NOW);
    expect(step1.fired).toEqual([stamped]);
    const step2 = detectFires(step1.snapshot, [{ ...stamped, active: false }], NOW + 1000);
    expect(step2.fired).toEqual([]);

    // Both in one update: one fire.
    expect(detectFires(before, [{ ...due, active: false, lastFiredAt: NOW }], NOW).fired).toHaveLength(1);
  });

  test("marking an upcoming reminder done is not a fire, and a due one marked done on this device is told apart by the caller's snapshot patch", () => {
    const upcoming = reminder("later", { fireAt: NOW + 2 * HOUR });
    expect(detectFires(buildSnapshot([upcoming]), [{ ...upcoming, active: false }], NOW).fired).toEqual([]);
    // fire_at a little ahead of this clock still counts as due (the clock may run behind the server's).
    const almost = reminder("almost", { fireAt: NOW + REMINDER_CLOCK_SKEW_MS - 1000 });
    expect(detectFires(buildSnapshot([almost]), [{ ...almost, active: false }], NOW).fired).toHaveLength(1);
    // The caller patches the snapshot to inactive before the echo arrives, so the echo is silent.
    const patched = buildSnapshot([{ ...almost, active: false }]);
    expect(detectFires(patched, [{ ...almost, active: false }], NOW).fired).toEqual([]);
  });

  test("recurring: every new last_fired_at fires again, and moving fire_at on is part of the same fire", () => {
    const day1 = NOW - DAY;
    const daily = reminder("daily", { recurrence: "daily", fireAt: day1 });
    let snapshot = buildSnapshot([daily]);

    // Day 1: last_fired_at set and fire_at moved to tomorrow in one update.
    const afterDay1 = { ...daily, lastFiredAt: day1 + 2000, fireAt: day1 + DAY };
    let result = detectFires(snapshot, [afterDay1], day1 + 5000);
    expect(result.fired).toEqual([afterDay1]);
    snapshot = result.snapshot;

    // Day 2.
    const afterDay2 = { ...afterDay1, lastFiredAt: day1 + DAY + 3000, fireAt: day1 + 2 * DAY };
    result = detectFires(snapshot, [afterDay2], day1 + DAY + 6000);
    expect(result.fired).toEqual([afterDay2]);
    snapshot = result.snapshot;

    // Seen again by the other source: silent.
    expect(detectFires(snapshot, [afterDay2], day1 + DAY + 9000).fired).toEqual([]);

    // last_fired_at first, fire_at moved in a second update: the second update is not another fire.
    const stamped = { ...afterDay2, lastFiredAt: day1 + 2 * DAY + 1000 };
    const step1 = detectFires(snapshot, [stamped], day1 + 2 * DAY + 2000);
    expect(step1.fired).toEqual([stamped]);
    const step2 = detectFires(step1.snapshot, [{ ...stamped, fireAt: day1 + 3 * DAY }], day1 + 2 * DAY + 3000);
    expect(step2.fired).toEqual([]);
  });

  test("recurring reminder whose fire_at is moved on with no last_fired_at written still fires once", () => {
    const weekly = reminder("weekly", { recurrence: "weekly", fireAt: NOW - MIN });
    const moved = { ...weekly, fireAt: NOW - MIN + 7 * DAY };
    const first = detectFires(buildSnapshot([weekly]), [moved], NOW);
    expect(first.fired).toEqual([moved]);
    expect(detectFires(first.snapshot, [moved], NOW + MIN).fired).toEqual([]);
    // A one-shot reminder rescheduled is not a fire.
    const once = reminder("once", { fireAt: NOW - MIN });
    expect(detectFires(buildSnapshot([once]), [{ ...once, fireAt: NOW + HOUR }], NOW).fired).toEqual([]);
    // A not-yet-due recurring reminder rescheduled is not a fire either.
    const future = reminder("future", { recurrence: "daily", fireAt: NOW + 3 * HOUR });
    expect(detectFires(buildSnapshot([future]), [{ ...future, fireAt: NOW + 4 * HOUR }], NOW).fired).toEqual([]);
  });

  test("an older copy of a row (an older last_fired_at) never undoes newer state or fires again", () => {
    const newer = reminder("a", { active: false, lastFiredAt: NOW - MIN });
    const older = reminder("a", { active: true, lastFiredAt: NOW - DAY });
    const result = detectFires(buildSnapshot([newer]), [older], NOW);
    expect(result.fired).toEqual([]);
    expect(result.snapshot.get("a")).toEqual(newer);
    // Same for a copy with no last_fired_at at all.
    expect(detectFires(buildSnapshot([newer]), [reminder("a")], NOW).snapshot.get("a")).toEqual(newer);
  });

  test("ids that are not in the new rows stay in the snapshot, and several reminders are handled independently", () => {
    const a = reminder("a");
    const b = reminder("b");
    const c = reminder("c");
    const result = detectFires(buildSnapshot([a, b]), [{ ...b, lastFiredAt: NOW }, c], NOW);
    expect(result.fired.map((r) => r.id)).toEqual(["b"]);
    expect([...result.snapshot.keys()].sort()).toEqual(["a", "b", "c"]);
  });
});

describe("firedSince (the away summary)", () => {
  test("counts reminders fired after the last-seen time, by last_fired_at or by a due retirement", () => {
    const since = NOW - 2 * HOUR;
    const rows = [
      reminder("fired-away", { active: false, lastFiredAt: NOW - 30 * MIN }),
      reminder("fired-before", { active: false, lastFiredAt: NOW - 5 * HOUR }),
      reminder("retired-away", { active: false, fireAt: NOW - HOUR }),
      reminder("retired-before", { active: false, fireAt: NOW - 4 * HOUR }),
      reminder("upcoming", { fireAt: NOW + HOUR }),
      reminder("recurring-fired", { recurrence: "daily", fireAt: NOW + DAY, lastFiredAt: NOW - HOUR }),
    ];
    expect(firedSince(rows, since, NOW).map((r) => r.id)).toEqual(["fired-away", "retired-away", "recurring-fired"]);
  });
});

describe("sortReminders", () => {
  test("upcoming by fire_at, then the rest by most recent fire", () => {
    const sorted = sortReminders([
      reminder("done-old", { active: false, lastFiredAt: NOW - 3 * DAY }),
      reminder("later", { fireAt: NOW + 2 * HOUR }),
      reminder("done-new", { active: false, lastFiredAt: NOW - HOUR }),
      reminder("sooner", { fireAt: NOW + HOUR }),
      reminder("done-unfired", { active: false, fireAt: NOW - 2 * DAY }),
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["sooner", "later", "done-new", "done-unfired", "done-old"]);
  });
});

// ---- the data calls, through the real data client with a fake fetch ----

type Call = { url: URL; method: string; headers: Record<string, string>; body?: string };

function fakeFetch(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { impl, calls };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function fakeProvider(token: string | null): AccessTokenProvider {
  const session: SupabaseSession | null = token
    ? { accessToken: token, refreshToken: "refresh", expiresAt: 4_000_000_000, user: { id: "user-a", email: "a@example.test" } }
    : null;
  return {
    getToken: async () => session?.accessToken ?? null,
    getSession: async () => session,
    setSession: async () => {},
    signOut: async () => {},
    subscribe: () => () => {},
  };
}

function row(id: string, extra?: Record<string, unknown>) {
  return {
    id,
    reminder_type: "hydration",
    message: `drink ${id}`,
    fire_at: new Date(NOW + HOUR).toISOString(),
    recurrence: "none",
    active: true,
    last_fired_at: null,
    created_at: new Date(NOW - DAY).toISOString(),
    ...extra,
  };
}

async function rejection(promise: Promise<unknown>): Promise<BbffDataError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BbffDataError);
    return error as BbffDataError;
  }
  throw new Error("expected the call to reject");
}

describe("reminder data calls", () => {
  beforeEach(() => setSystemTime(new Date(NOW)));
  afterEach(() => setSystemTime());

  function api(handler: (call: Call) => Response, token: string | null = "token-a") {
    const fetchMock = fakeFetch(handler);
    return { reminders: createBbffRemindersApi({ fetchImpl: fetchMock.impl, tokenProvider: fakeProvider(token), config: CONFIG }), calls: fetchMock.calls };
  }

  test("list asks for upcoming active rows by fire_at and the last 30 days of inactive ones, with the user's bearer token", async () => {
    const { reminders, calls } = api((call) =>
      call.url.searchParams.get("active") === "eq.true"
        ? json([row("up-1"), row("up-2", { fire_at: new Date(NOW + 30 * MIN).toISOString(), recurrence: "daily" })])
        : json([
            row("old-1", { active: false, last_fired_at: new Date(NOW - 2 * DAY).toISOString() }),
            row("old-2", { active: false, last_fired_at: new Date(NOW - HOUR).toISOString() }),
          ]),
    );
    const list = await reminders.list();

    expect(list.map((r) => [r.id, r.active, r.recurrence])).toEqual([
      ["up-2", true, "daily"],
      ["up-1", true, "none"],
      ["old-2", false, "none"],
      ["old-1", false, "none"],
    ]);

    expect(calls).toHaveLength(2);
    const upcoming = calls.find((c) => c.url.searchParams.get("active") === "eq.true")!;
    const recent = calls.find((c) => c.url.searchParams.get("active") === "eq.false")!;
    const since = new Date(NOW - 30 * DAY).toISOString();
    for (const call of [upcoming, recent]) {
      expect(call.method).toBe("GET");
      expect(call.url.origin + call.url.pathname).toBe(`${CONFIG.supabaseUrl}/rest/v1/reminders`);
      expect(call.headers.Authorization).toBe("Bearer token-a");
      expect(call.headers.apikey).toBe("fake-anon-key");
      expect(call.url.searchParams.get("limit")).toBe(String(REMINDER_LIST_CAP));
      expect(call.url.searchParams.get("select")).toBe("id,reminder_type,message,fire_at,recurrence,active,last_fired_at,created_at");
    }
    expect(upcoming.url.searchParams.get("order")).toBe("fire_at.asc");
    expect(recent.url.searchParams.get("order")).toBe("last_fired_at.desc,fire_at.desc");
    expect(recent.url.searchParams.get("or")).toBe(`(last_fired_at.gte.${since},and(last_fired_at.is.null,fire_at.gte.${since}))`);
  });

  test("list drops unreadable rows and duplicates, and caps the result at 200 rows with upcoming first", async () => {
    const many = Array.from({ length: 150 }, (_, i) => row(`up-${i}`, { fire_at: new Date(NOW + (i + 1) * MIN).toISOString() }));
    const old = Array.from({ length: 150 }, (_, i) =>
      row(`old-${i}`, { active: false, last_fired_at: new Date(NOW - (i + 1) * MIN).toISOString() }),
    );
    const { reminders } = api((call) =>
      call.url.searchParams.get("active") === "eq.true" ? json([...many, { nonsense: true }, many[0]]) : json([...old, "junk"]),
    );
    const list = await reminders.list();
    expect(list).toHaveLength(REMINDER_LIST_CAP);
    expect(list.filter((r) => r.active)).toHaveLength(150);
    expect(list.slice(0, 150).every((r) => r.active)).toBe(true);
    expect(list[150]!.id).toBe("old-0");
    expect(new Set(list.map((r) => r.id)).size).toBe(REMINDER_LIST_CAP);
  });

  test("markDone sends one PATCH of active=false filtered by id, with the user's bearer token", async () => {
    const { reminders, calls } = api(() => json([row("rem-1", { active: false })]));
    const done = await reminders.markDone("rem-1");
    expect(done.active).toBe(false);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.method).toBe("PATCH");
    expect(call.url.origin + call.url.pathname).toBe(`${CONFIG.supabaseUrl}/rest/v1/reminders`);
    expect(call.url.searchParams.get("id")).toBe("eq.rem-1");
    expect(JSON.parse(call.body!)).toEqual({ active: false });
    expect(call.headers.Authorization).toBe("Bearer token-a");
    expect(call.headers.apikey).toBe("fake-anon-key");
    expect(call.headers.Prefer).toBe("return=representation");
  });

  test("markDone with no id sends nothing; an empty answer (not your row, or gone) is not_found; no session sends nothing", async () => {
    const blank = api(() => json([]));
    expect((await rejection(blank.reminders.markDone("  "))).kind).toBe("bad_request");
    expect(blank.calls).toHaveLength(0);

    const missing = api(() => json([]));
    expect((await rejection(missing.reminders.markDone("rem-9"))).kind).toBe("not_found");
    expect(missing.calls).toHaveLength(1);

    const signedOut = api(() => json([]), null);
    expect((await rejection(signedOut.reminders.markDone("rem-1"))).kind).toBe("unauthorized");
    expect((await rejection(signedOut.reminders.list())).kind).toBe("unauthorized");
    expect(signedOut.calls).toHaveLength(0);
  });

  test("a failing update maps to a typed error and every error kind has a short English message", async () => {
    const failing = api(() => json({ message: "nope" }, 403));
    expect((await rejection(failing.reminders.markDone("rem-1"))).kind).toBe("forbidden");

    const kinds: BbffDataErrorKind[] = ["unauthorized", "forbidden", "not_found", "rate_limited", "server", "network", "bad_request", "not_configured"];
    for (const kind of kinds) {
      const key = reminderErrorKey(new BbffDataError(kind));
      expect(key).toBe(`bbff_feature.reminders.error_${kind}`);
      expect(t(key)).not.toBe(key);
    }
    expect(reminderErrorKey(new Error("boom"))).toBe("bbff_feature.reminders.error_server");
  });
});
