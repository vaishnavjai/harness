// Pure recurrence core for native calendar events (CALENDAR.md, "Time semantics").
// Relative imports only and no server-only.
import ICAL from 'ical.js';

/** The calendar_events columns that decide when an event occurs. */
export type Series = {
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  timezone: string;
  rrule: string | null;
};

export type Occurrence = { start: Date; end: Date };

const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Wall clock minus UTC, in ms, for `zone` at instant `utcMs`. Throws RangeError on an unknown zone. */
function offsetAt(utcMs: number, zone: string): number {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(utcMs)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

export function isTimeZone(zone: string): boolean {
  try {
    offsetAt(0, zone);
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock time in `zone` at `utcMs`, expressed as ms "as if UTC" (read it with getUTC*). */
export const utcToWall = (utcMs: number, zone: string) => utcMs + offsetAt(utcMs, zone);

/**
 * UTC instant of a wall-clock time in `zone`. A time repeated by a fall-back takes its earlier
 * instant, and one skipped by a spring-forward uses the pre-gap offset (RFC 5545 §3.3.5).
 */
export function wallToUtc(wallMs: number, zone: string): number {
  const before = offsetAt(wallMs - DAY, zone);
  const after = offsetAt(wallMs + DAY, zone);
  if (offsetAt(wallMs - before, zone) === before) return wallMs - before;
  if (offsetAt(wallMs - after, zone) === after) return wallMs - after;
  return wallMs - before;
}

/** A floating ical.js time from wall ms. */
export function wallTime(wallMs: number, isDate: boolean): ICAL.Time {
  const d = new Date(wallMs);
  return ICAL.Time.fromData({
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
    hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), isDate,
  });
}

function parseRrule(rrule: string): Record<string, string> | null {
  const parts: Record<string, string> = {};
  for (const pair of rrule.split(';')) {
    const m = /^([A-Z]+)=([^=]+)$/.exec(pair);
    if (!m || m[1] in parts) return null;
    parts[m[1]] = m[2];
  }
  return parts;
}

/** UNTIL as a UTC instant (a bare date is 00:00Z); NaN if malformed or not a real date like 20260231. */
function untilMs(v: string): number {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)Z)?$/.exec(v);
  if (!m) return NaN;
  const [y, mo, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0));
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const t = new Date(ms);
  return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && h < 24 && mi < 60 && s < 60 ? ms : NaN;
}

const KEYS = ['FREQ', 'INTERVAL', 'UNTIL', 'COUNT', 'BYDAY'];
const BYDAY = /^(MO|TU|WE|TH|FR|SA|SU)(,(MO|TU|WE|TH|FR|SA|SU))*$/;

/** Why `rrule` is outside the allowed subset (CALENDAR.md Q4), or null when it is allowed. */
export function rruleError(rrule: string, allDay: boolean): string | null {
  const r = parseRrule(rrule);
  if (!r) return 'RRULE must be KEY=VALUE pairs joined by ";", uppercase, each key once (no "RRULE:" prefix)';
  const extra = Object.keys(r).find((k) => !KEYS.includes(k));
  if (extra) return `${extra} is not supported`;
  if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(r.FREQ)) return 'FREQ must be DAILY, WEEKLY or MONTHLY';
  if (r.INTERVAL !== undefined && !/^[1-9]\d{0,2}$/.test(r.INTERVAL)) return 'INTERVAL must be 1-999';
  if (r.COUNT !== undefined && !/^[1-9]\d{0,3}$/.test(r.COUNT)) return 'COUNT must be 1-9999';
  if (r.UNTIL !== undefined && r.COUNT !== undefined) return 'Use UNTIL or COUNT, not both';
  // RFC 5545: UNTIL takes DTSTART's value type, and is UTC when DTSTART carries a TZID.
  if (r.UNTIL !== undefined && (r.UNTIL.length !== (allDay ? 8 : 16) || Number.isNaN(untilMs(r.UNTIL)))) {
    return allDay ? 'UNTIL must be a date (YYYYMMDD) on an all-day event' : 'UNTIL must be UTC (YYYYMMDDTHHMMSSZ)';
  }
  if (r.BYDAY !== undefined && (r.FREQ !== 'WEEKLY' || !BYDAY.test(r.BYDAY))) {
    return 'BYDAY is only allowed with FREQ=WEEKLY, as days like MO,WE,FR';
  }
  return null;
}

/**
 * Occurrences of `ev` overlapping [from, to). Timed events repeat in wall time in ev.timezone, so
 * 09:00 stays 09:00 across DST. All-day events repeat on their UTC dates and are never shifted.
 */
export function expand(ev: Series, from: Date, to: Date): Occurrence[] {
  const start = Date.parse(ev.starts_at);
  const dur = Date.parse(ev.ends_at) - start;
  const lo = from.getTime();
  const hi = to.getTime();
  const out: Occurrence[] = [];
  const add = (s: number) => {
    if (s < hi && (s + dur > lo || s >= lo)) out.push({ start: new Date(s), end: new Date(s + dur) });
  };
  if (!ev.rrule) {
    add(start);
    return out;
  }

  const zone = ev.all_day ? 'UTC' : ev.timezone;
  const until = parseRrule(ev.rrule)?.UNTIL;
  const untilAt = until ? untilMs(until) : Infinity;
  const recur = ICAL.Recur.fromString(ev.rrule);
  recur.until = null; // UNTIL is an instant; ical.js would compare it against floating wall time
  const it = recur.iterator(wallTime(utcToWall(start, zone), ev.all_day));
  for (let t = it.next(); t; t = it.next()) {
    const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
    if (wall + dur + DAY < lo) continue; // well before the range: skip the Intl lookups
    const s = wallToUtc(wall, zone);
    if (s > untilAt || s >= hi) break;
    add(s);
  }
  return out;
}
