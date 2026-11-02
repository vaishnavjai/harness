// Pure view-model helpers for the calendar page: the month grid, which days an occurrence covers,
// and the event form <-> calendar_events row mapping. Relative imports only.
import { z } from 'zod';
import { isTimeZone, rruleError, utcToWall, wallToUtc, type Series } from './recurrence';

export type EventRow = Series & {
  id: string;
  calendar_id: string;
  title: string;
  notes: string | null;
  location: string | null;
};

/** What the event form shows; every field is a form value. */
export type EventFormValues = {
  calendar_id: string;
  title: string;
  notes: string;
  location: string;
  all_day: boolean;
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
  timezone: string;
  freq: '' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
  interval: string;
  byday: string[];
  ends: 'never' | 'until' | 'count';
  until: string;
  count: string;
};

const DAY = 86_400_000;
const key = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Today's YYYY-MM-DD in `tz`. */
export const todayKey = (tz: string, now = Date.now()) => key(utcToWall(now, tz));

/** `month` (YYYY-MM) moved by `n` months. */
export const shiftMonth = (month: string, n: number) => {
  const d = new Date(dayMs(`${month}-01`));
  return key(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).slice(0, 7);
};

/** The 6x7 Monday-first grid around `month`, and the instants bounding it in `tz`. */
export function monthGrid(month: string, tz: string) {
  const first = dayMs(`${month}-01`);
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY;
  const days = Array.from({ length: 42 }, (_, i) => key(start + i * DAY));
  return { days, from: new Date(wallToUtc(start, tz)), to: new Date(wallToUtc(start + 42 * DAY, tz)) };
}

/** Days an occurrence covers: all-day by its UTC dates, timed by wall dates in `tz`. Ends are exclusive. */
export function dayKeys(start: Date, end: Date, allDay: boolean, tz: string): string[] {
  const s = allDay ? start.getTime() : utcToWall(start.getTime(), tz);
  const e = allDay ? end.getTime() : utcToWall(end.getTime(), tz);
  const first = Math.floor(s / DAY);
  const last = Math.max(first, Math.ceil(e / DAY) - 1);
  return Array.from({ length: Math.min(last - first + 1, 62) }, (_, i) => key((first + i) * DAY));
}

// Years are bounded because a series expands from its start: an ancient DAILY event costs CPU on every view.
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must be YYYY-MM-DD')
  .refine((d) => key(dayMs(d) || 0) === d && +d.slice(0, 4) >= 1970 && +d.slice(0, 4) <= 2100, 'Use a real date between 1970 and 2100');
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (t: string) => (+t.slice(0, 2) * 60 + +t.slice(3, 5)) * 60_000;

const EventForm = z.object({
  calendar_id: z.string().uuid('Pick a calendar'),
  title: z.string().trim().min(1, 'Title is required').max(200),
  notes: z.string().trim().max(4000),
  location: z.string().trim().max(200),
  all_day: z.boolean(),
  start_date: date,
  end_date: date,
  start_time: z.string(),
  end_time: z.string(),
  timezone: z.string().refine(isTimeZone, 'Unknown timezone'),
  freq: z.enum(['', 'DAILY', 'WEEKLY', 'MONTHLY']),
  interval: z.coerce.number().int().min(1).max(999),
  byday: z.array(z.enum(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'])),
  ends: z.enum(['never', 'until', 'count']),
  until: z.string(),
  count: z.string(),
});

export type EventWrite = Omit<EventRow, 'id'>;

/** Validate the event form and build the calendar_events columns it writes. */
export function parseEventForm(fd: FormData): { row: EventWrite } | { error: string } {
  const text = (k: string) => String(fd.get(k) ?? '');
  const p = EventForm.safeParse({
    calendar_id: text('calendar_id'), title: text('title'), notes: text('notes'), location: text('location'),
    all_day: fd.get('all_day') === 'on', start_date: text('start_date'), end_date: text('end_date'),
    start_time: text('start_time'), end_time: text('end_time'), timezone: text('timezone'),
    freq: text('freq'), interval: text('interval') || '1', byday: fd.getAll('byday'),
    ends: text('ends') || 'never', until: text('until'), count: text('count'),
  });
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Invalid event' };
  const f = p.data;

  let starts = dayMs(f.start_date);
  let ends = dayMs(f.end_date) + DAY; // all-day: the form's end date is inclusive, the column exclusive
  if (!f.all_day) {
    if (!TIME.test(f.start_time) || !TIME.test(f.end_time)) return { error: 'Start and end times are required' };
    starts = wallToUtc(starts + minutes(f.start_time), f.timezone);
    ends = wallToUtc(dayMs(f.end_date) + minutes(f.end_time), f.timezone);
  }
  if (ends < starts) return { error: 'The event ends before it starts' };

  let rrule: string | null = null;
  if (f.freq) {
    rrule = `FREQ=${f.freq}${f.interval > 1 ? `;INTERVAL=${f.interval}` : ''}`;
    if (f.freq === 'WEEKLY' && f.byday.length) rrule += `;BYDAY=${f.byday.join(',')}`;
    if (f.ends === 'count') {
      if (!/^[1-9]\d{0,3}$/.test(f.count)) return { error: 'Repeat count must be 1–9999' };
      rrule += `;COUNT=${f.count}`;
    }
    if (f.ends === 'until') {
      const u = date.safeParse(f.until);
      if (!u.success) return { error: 'Pick the last date of the repeat' };
      // Timed: the last second of that local day, as UTC (RFC 5545 wants UTC beside a TZID).
      const at = f.all_day ? dayMs(u.data) : wallToUtc(dayMs(u.data) + DAY - 1000, f.timezone);
      if (at < starts) return { error: 'The repeat ends before the event starts' };
      const iso = new Date(at).toISOString().replace(/[-:]/g, '');
      rrule += `;UNTIL=${f.all_day ? iso.slice(0, 8) : `${iso.slice(0, 15)}Z`}`;
    }
    const err = rruleError(rrule, f.all_day);
    if (err) return { error: err };
  }

  return {
    row: {
      calendar_id: f.calendar_id, title: f.title, notes: f.notes || null, location: f.location || null,
      starts_at: new Date(starts).toISOString(), ends_at: new Date(ends).toISOString(),
      all_day: f.all_day, timezone: f.timezone, rrule,
    },
  };
}

/** The form values that reproduce `ev` (edits apply to the whole series). */
export function eventFormValues(ev: EventRow): EventFormValues {
  const wall = (ms: number) => new Date(ev.all_day ? ms : utcToWall(ms, ev.timezone)).toISOString();
  const s = wall(Date.parse(ev.starts_at));
  const e = wall(Date.parse(ev.ends_at) - (ev.all_day ? DAY : 0));
  const r: Record<string, string> = Object.fromEntries((ev.rrule ?? '').split(';').filter(Boolean).map((p) => p.split('=')));
  const u = r.UNTIL ?? '';
  const untilMs = Date.UTC(+u.slice(0, 4), +u.slice(4, 6) - 1, +u.slice(6, 8), +u.slice(9, 11), +u.slice(11, 13), +u.slice(13, 15));
  return {
    calendar_id: ev.calendar_id, title: ev.title, notes: ev.notes ?? '', location: ev.location ?? '',
    all_day: ev.all_day, timezone: ev.timezone,
    // An all-day event offers 09:00–10:00 in case the user unticks all-day.
    start_date: s.slice(0, 10), start_time: ev.all_day ? '09:00' : s.slice(11, 16),
    end_date: e.slice(0, 10), end_time: ev.all_day ? '10:00' : e.slice(11, 16),
    freq: (r.FREQ ?? '') as EventFormValues['freq'], interval: r.INTERVAL ?? '1', byday: r.BYDAY ? r.BYDAY.split(',') : [],
    ends: u ? 'until' : r.COUNT ? 'count' : 'never',
    until: u ? key(ev.all_day ? untilMs : utcToWall(untilMs, ev.timezone)) : '', count: r.COUNT ?? '',
  };
}
