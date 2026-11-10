import { describe, expect, test } from "bun:test";

import {
  CATCH_UP_WINDOW_MS,
  MAX_ACTIVE_TASKS,
  MIN_INTERVAL_MINUTES,
  describeSchedule,
  formatLocalWall,
  nextOccurrence,
  nextOccurrences,
  planDue,
  proposalSchema,
  scheduleError,
  scheduleSchema,
  type Schedule,
} from "./scheduled-tasks-schedule.js";

const NY = "America/New_York";
const z = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
const daily8: Schedule = { kind: "daily", time: "08:00" };

describe("constants", () => {
  test("limits", () => {
    expect(MIN_INTERVAL_MINUTES).toBe(15);
    expect(MAX_ACTIVE_TASKS).toBe(20);
    expect(CATCH_UP_WINDOW_MS).toBe(12 * 3600_000);
  });
});

describe("schema", () => {
  test("interval 15 is accepted and 14 is rejected", () => {
    expect(scheduleSchema.safeParse({ kind: "interval", everyMinutes: 15 }).success).toBe(true);
    expect(scheduleSchema.safeParse({ kind: "interval", everyMinutes: 14 }).success).toBe(false);
  });
  test("rejects malformed times and days", () => {
    expect(scheduleSchema.safeParse({ kind: "daily", time: "8:00" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "daily", time: "24:00" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "weekly", days: [], time: "08:00" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "once", at: "2026-02-31T09:00" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "once", at: "2026-11-11T09:00:30" }).success).toBe(true);
  });
  test("a past once is an error, a future once is not", () => {
    const once: Schedule = { kind: "once", at: "2026-11-11T09:00" };
    expect(scheduleError(once, z(2026, 11, 12), NY)).toBeTruthy();
    expect(scheduleError(once, z(2026, 11, 10), NY)).toBeNull();
    expect(scheduleError(daily8, z(2026, 11, 10), NY)).toBeNull();
  });
});

describe("nextOccurrence and DST (America/New_York, 2026)", () => {
  test("daily 08:00 keeps the local hour across both transitions", () => {
    expect(nextOccurrence(daily8, z(2026, 3, 6, 20), NY)).toBe(z(2026, 3, 7, 13));
    expect(nextOccurrence(daily8, z(2026, 3, 8, 13), NY)).toBe(z(2026, 3, 9, 12));
    expect(nextOccurrence(daily8, z(2026, 10, 30, 20), NY)).toBe(z(2026, 10, 31, 12));
    expect(nextOccurrence(daily8, z(2026, 11, 1, 14), NY)).toBe(z(2026, 11, 2, 13));
  });
  test("a nonexistent 02:30 runs at 03:30", () => {
    const s: Schedule = { kind: "daily", time: "02:30" };
    expect(nextOccurrence(s, z(2026, 3, 8, 0), NY)).toBe(z(2026, 3, 8, 7, 30));
  });
  test("an ambiguous 01:30 runs once, at its first occurrence", () => {
    const s: Schedule = { kind: "daily", time: "01:30" };
    const first = nextOccurrence(s, z(2026, 11, 1, 0), NY);
    expect(first).toBe(z(2026, 11, 1, 5, 30));
    expect(nextOccurrence(s, first!, NY)).toBe(z(2026, 11, 2, 6, 30));
  });
  test("weekly mon-fri 08:00 skips the weekend", () => {
    const s: Schedule = { kind: "weekly", days: ["mon", "tue", "wed", "thu", "fri"], time: "08:00" };
    expect(nextOccurrence(s, z(2026, 11, 13, 14), NY)).toBe(z(2026, 11, 16, 13));
  });
  test("once is strictly after, then null", () => {
    const s: Schedule = { kind: "once", at: "2026-11-11T09:00" };
    expect(nextOccurrence(s, z(2026, 11, 10), NY)).toBe(z(2026, 11, 11, 14));
    expect(nextOccurrence(s, z(2026, 11, 11, 14), NY)).toBeNull();
  });
  test("interval counts from its anchor, ignoring DST", () => {
    const anchorAt = z(2026, 3, 7, 12);
    const s = { kind: "interval", everyMinutes: 120, anchorAt } as const;
    expect(nextOccurrence(s, anchorAt, NY)).toBe(anchorAt + 2 * 3600_000);
    expect(nextOccurrence(s, anchorAt + 3 * 3600_000, NY)).toBe(anchorAt + 4 * 3600_000);
  });
  test("nextOccurrences returns three", () => {
    expect(nextOccurrences(daily8, z(2026, 11, 10), NY, 3)).toHaveLength(3);
  });
  test("formatLocalWall is the inverse for a once schedule", () => {
    const t = z(2026, 11, 11, 14, 0) + 5000;
    const at = formatLocalWall(t, NY);
    expect(at).toBe("2026-11-11T09:00:05");
    expect(nextOccurrence({ kind: "once", at }, t - 1, NY)).toBe(t);
  });
});

describe("planDue (UTC)", () => {
  const U = "UTC";
  test("on time: one run, nothing skipped, next is tomorrow", () => {
    const next = z(2026, 11, 10, 8);
    const p = planDue(daily8, next, next + 30_000, U);
    expect(p).toEqual({ skipped: null, runFor: next, nextRunAt: z(2026, 11, 11, 8) });
  });
  test("2 h late: one run", () => {
    const next = z(2026, 11, 10, 8);
    const p = planDue(daily8, next, z(2026, 11, 10, 10), U);
    expect(p.runFor).toBe(next);
    expect(p.skipped).toBeNull();
  });
  test("daily missed 3 days, now 10:00: skipped 3 and run today 08:00", () => {
    const p = planDue(daily8, z(2026, 11, 7, 8), z(2026, 11, 10, 10), U);
    expect(p.skipped?.count).toBe(3);
    expect(p.runFor).toBe(z(2026, 11, 10, 8));
    expect(p.nextRunAt).toBe(z(2026, 11, 11, 8));
  });
  test("now 23:00 and the latest miss was 15 h ago: all skipped, no run", () => {
    const p = planDue(daily8, z(2026, 11, 9, 8), z(2026, 11, 10, 23), U);
    expect(p.skipped?.count).toBe(2);
    expect(p.runFor).toBeNull();
    expect(p.nextRunAt).toBe(z(2026, 11, 11, 8));
  });
  test("hourly over 3 days: skipped count plus one run", () => {
    const hourly = { kind: "interval", everyMinutes: 60, anchorAt: z(2026, 11, 7, 0) } as const;
    const now = z(2026, 11, 10, 0, 30);
    const p = planDue(hourly, z(2026, 11, 7, 1), now, U);
    // misses: 7th 01:00 .. 10th 00:00 = 72; recent = within 12 h of now => 12:30 on the 9th .. 00:00 => 12
    expect(p.runFor).toBe(z(2026, 11, 10, 0));
    expect(p.skipped?.count).toBe(60);
    expect(p.nextRunAt).toBe(z(2026, 11, 10, 1));
  });
  test("once missed by 13 h: skipped, no run, no next", () => {
    const at = "2026-11-10T08:00";
    const p = planDue({ kind: "once", at }, z(2026, 11, 10, 8), z(2026, 11, 10, 21), U);
    expect(p.skipped?.count).toBe(1);
    expect(p.runFor).toBeNull();
    expect(p.nextRunAt).toBeNull();
  });
});

describe("proposalSchema", () => {
  const ok = (v: unknown) => proposalSchema.safeParse(v).success;
  test("create needs name, prompt and schedule", () => {
    expect(ok({ action: "create", name: "Summary", prompt: "Summarise my day", schedule: daily8 })).toBe(true);
    expect(ok({ action: "create", name: "Summary", prompt: "Summarise my day" })).toBe(false);
    expect(ok({ action: "create", prompt: "x", schedule: daily8 })).toBe(false);
  });
  test("other actions need a task id; update needs a change", () => {
    expect(ok({ action: "pause", taskId: "sch_1" })).toBe(true);
    expect(ok({ action: "delete" })).toBe(false);
    expect(ok({ action: "update", taskId: "sch_1" })).toBe(false);
    expect(ok({ action: "update", taskId: "sch_1", name: "New" })).toBe(true);
  });
  test("limits name and prompt length", () => {
    expect(ok({ action: "create", name: "n".repeat(81), prompt: "x", schedule: daily8 })).toBe(false);
    expect(ok({ action: "create", name: "n", prompt: "x".repeat(4001), schedule: daily8 })).toBe(false);
  });
  test("exposes a plain object shape for tool args", () => {
    expect(Object.keys(proposalSchema.shape).sort()).toEqual(["action", "name", "prompt", "schedule", "taskId"]);
  });
});

describe("describeSchedule", () => {
  test("plain words", () => {
    expect(describeSchedule({ kind: "weekly", days: ["mon", "tue", "wed", "thu", "fri"], time: "08:00" })).toBe("Every weekday at 8:00 AM");
    expect(describeSchedule({ kind: "daily", time: "09:00" })).toBe("Every day at 9:00 AM");
    expect(describeSchedule({ kind: "weekly", days: ["thu", "mon"], time: "18:30" })).toBe("Every Monday and Thursday at 6:30 PM");
    expect(describeSchedule({ kind: "interval", everyMinutes: 120 })).toBe("Every 2 hours");
    expect(describeSchedule({ kind: "interval", everyMinutes: 45 })).toBe("Every 45 minutes");
    expect(describeSchedule({ kind: "once", at: "2026-11-11T09:00" })).toBe("Once on Wed, Nov 11 at 9:00 AM");
    expect(describeSchedule({ kind: "daily", time: "00:05" })).toBe("Every day at 12:05 AM");
    expect(describeSchedule({ kind: "daily", time: "12:00" })).toBe("Every day at 12:00 PM");
  });
});
