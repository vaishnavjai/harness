/**
 * Schedule model and local-time math for scheduled tasks.
 * Pure (zod + Intl only) so the engine plugin bundle can import it.
 */
import { z } from "zod";

export const MIN_INTERVAL_MINUTES = 15;
export const MAX_ACTIVE_TASKS = 20;
export const CATCH_UP_WINDOW_MS = 12 * 3_600_000;
const MAX_CATCH_UP_SCAN = 100_000;
const DAY_MS = 86_400_000;

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM");
const onceAt = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "Use local YYYY-MM-DDTHH:MM")
  .refine((v) => {
    const [y, m, d] = v.slice(0, 10).split("-").map(Number) as [number, number, number];
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, "Not a real calendar date");

export const scheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("once"), at: onceAt }),
  z.object({ kind: z.literal("daily"), time }),
  z.object({
    kind: z.literal("weekly"),
    days: z.array(z.enum(DAYS)).min(1).max(7).refine((d) => new Set(d).size === d.length, "Duplicate days"),
    time,
  }),
  z.object({ kind: z.literal("interval"), everyMinutes: z.number().int().min(MIN_INTERVAL_MINUTES).max(10_080) }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;
/** A saved schedule: an interval also carries the instant it counts from. */
export type StoredSchedule = Schedule & { anchorAt?: number };

export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Interval anchor: the save time rounded up to the next whole minute. */
export function anchorSchedule(s: Schedule, now: number): StoredSchedule {
  return s.kind === "interval" ? { ...s, anchorAt: Math.ceil(now / 60_000) * 60_000 } : s;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function wallParts(t: number, tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric",
    });
    formatters.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(t)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return p as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
}
/** Wall-clock offset from UTC at instant t, in ms. */
function offset(t: number, tz: string) {
  const p = wallParts(t, tz);
  const whole = Math.floor(t / 1000) * 1000;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - whole;
}
/**
 * Local wall time (as a UTC-style ms) to an instant. An ambiguous time maps to
 * its first occurrence; a nonexistent one (spring-forward gap) maps past the gap.
 */
function wallToInstant(wall: number, tz: string) {
  const offsets = [offset(wall - DAY_MS, tz), offset(wall + DAY_MS, tz)];
  const valid = offsets.map((o) => wall - o).filter((t) => t + offset(t, tz) === wall);
  return valid.length ? Math.min(...valid) : wall - Math.min(...offsets);
}

/** Instant to "YYYY-MM-DDTHH:MM:SS" in tz (the inverse of a `once` value). */
export function formatLocalWall(ms: number, tz: string) {
  const p = wallParts(ms, tz);
  const n = (v: number, w = 2) => String(v).padStart(w, "0");
  return `${n(p.year, 4)}-${n(p.month)}-${n(p.day)}T${n(p.hour)}:${n(p.minute)}:${n(p.second)}`;
}

function onceInstant(at: string, tz: string) {
  const [d, t] = at.split("T") as [string, string];
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const [h, mi, s] = t.split(":").map(Number) as [number, number, number | undefined];
  return wallToInstant(Date.UTC(y, m - 1, day, h, mi, s ?? 0), tz);
}

/** The first run strictly after `after`, or null when none is left. */
export function nextOccurrence(s: StoredSchedule, after: number, tz: string): number | null {
  if (s.kind === "once") {
    const t = onceInstant(s.at, tz);
    return t > after ? t : null;
  }
  if (s.kind === "interval") {
    const every = s.everyMinutes * 60_000;
    const anchor = s.anchorAt ?? 0;
    return anchor + Math.max(1, Math.floor((after - anchor) / every) + 1) * every;
  }
  const [h, mi] = s.time.split(":").map(Number) as [number, number];
  const p = wallParts(after, tz);
  for (let k = 0; k < 400; k++) {
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day + k));
    if (s.kind === "weekly" && !s.days.includes(DAYS[day.getUTCDay()]!)) continue;
    const t = wallToInstant(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, mi), tz);
    if (t > after) return t;
  }
  return null;
}

export function nextOccurrences(s: StoredSchedule, after: number, tz: string, count: number) {
  const out: number[] = [];
  let at = after;
  while (out.length < count) {
    const t = nextOccurrence(s, at, tz);
    if (t === null) break;
    out.push(t);
    at = t;
  }
  return out;
}

/** What the agent proposes and the person confirms on a card. */
export const proposalSchema = z
  .object({
    action: z.enum(["create", "update", "pause", "resume", "delete"]),
    taskId: z.string().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(80).optional(),
    prompt: z.string().trim().min(1).max(4000).optional(),
    schedule: scheduleSchema.optional(),
  })
  .superRefine((p, ctx) => {
    const need = (ok: unknown, path: string, message: string) => ok || ctx.addIssue({ code: "custom", path: [path], message });
    if (p.action === "create") {
      need(p.name, "name", "A name is required");
      need(p.prompt, "prompt", "A prompt is required");
      need(p.schedule, "schedule", "A schedule is required");
    } else {
      need(p.taskId, "taskId", "taskId is required");
      if (p.action === "update") need(p.name || p.prompt || p.schedule, "action", "Change at least one of name, prompt or schedule");
    }
  });
export type Proposal = z.infer<typeof proposalSchema>;

/** Why a schedule cannot be saved right now, or null. */
export function scheduleError(s: Schedule, now: number, tz: string) {
  return s.kind === "once" && nextOccurrence(s, now, tz) === null ? "That time has already passed." : null;
}

export type DuePlan = {
  skipped: { count: number; from: number; to: number } | null;
  runFor: number | null;
  nextRunAt: number | null;
};
/**
 * What to do with a task whose nextRunAt has passed: misses older than the
 * catch-up window are only counted; any recent miss becomes a single run.
 */
export function planDue(s: StoredSchedule, nextRunAt: number, now: number, tz: string): DuePlan {
  const cutoff = now - CATCH_UP_WINDOW_MS;
  let count = 0, from = 0, to = 0, runFor: number | null = null;
  // ponytail: scan capped at 100k misses; beyond that the oldest are not counted
  for (let t: number | null = nextRunAt, i = 0; t !== null && t <= now && i < MAX_CATCH_UP_SCAN; i++) {
    if (t < cutoff) {
      if (!count) from = t;
      count++;
      to = t;
    } else runFor = t;
    t = nextOccurrence(s, t, tz);
  }
  return { skipped: count ? { count, from, to } : null, runFor, nextRunAt: nextOccurrence(s, now, tz) };
}

function clock(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
function list(items: string[]) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
/** Plain-words description, e.g. "Every weekday at 8:00 AM". */
export function describeSchedule(s: Schedule) {
  if (s.kind === "daily") return `Every day at ${clock(s.time)}`;
  if (s.kind === "interval") {
    const n = s.everyMinutes;
    if (n % 60) return `Every ${n} minutes`;
    return n === 60 ? "Every hour" : `Every ${n / 60} hours`;
  }
  if (s.kind === "once") {
    const [y, m, d] = s.at.slice(0, 10).split("-").map(Number) as [number, number, number];
    const weekday = DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!.slice(0, 3);
    return `Once on ${weekday}, ${MONTHS[m - 1]} ${d} at ${clock(s.at.slice(11, 16))}`;
  }
  const idx = [...new Set(s.days)].map((d) => DAYS.indexOf(d)).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const weekdays = idx.length === 5 && ![0, 6].some((d) => idx.includes(d));
  return `Every ${weekdays ? "weekday" : list(idx.map((i) => DAY_NAMES[i]!))} at ${clock(s.time)}`;
}
