// Pure ICS core: read a subscribed feed into occurrences; write a native calendar as a feed.
// Relative imports only and no server-only.
import ICAL from 'ical.js';
import { isTimeZone, utcToWall, wallTime, wallToUtc, type Series } from './recurrence';

export type FeedOccurrence = {
  uid: string;
  title: string;
  notes: string | null;
  location: string | null;
  start: Date;
  end: Date;
  all_day: boolean;
  recurring: boolean;
};

export type ExportEvent = Series & {
  id: string;
  title: string;
  notes: string | null;
  location: string | null;
  updated_at: string;
};

// Feed text is untrusted: cap total RRULE steps per parse so a hostile rule can't pin the CPU.
// shortcut: ical.js iterates from DTSTART (~6 µs/step), so a huge feed of old daily series truncates
// at the cap; fast-forward each series to the range if real feeds hit it.
const STEP_BUDGET = 100_000;

/** UTC ms of an ical.js time. Dates are 00:00Z; floating times are read in `tzid` if it is IANA, else `zone`. */
function at(t: ICAL.Time, tzid: string | undefined, zone: string): number {
  if (t.isDate) return Date.UTC(t.year, t.month - 1, t.day);
  // A TZID with no VTIMEZONE in the feed (our own export, for one) leaves ical.js with floating time.
  if (t.zone?.tzid !== 'floating') return t.toUnixTime() * 1000;
  const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  return wallToUtc(wall, tzid && isTimeZone(tzid) ? tzid : zone);
}

const tzidOf = (ev: ICAL.Event, prop: string): string | undefined =>
  (ev.component.getFirstProperty(prop) ?? ev.component.getFirstProperty('dtstart'))?.getParameter('tzid') as
    | string
    | undefined;

/**
 * Occurrences of every VEVENT in `text` overlapping [from, to), with EXDATEs removed and
 * RECURRENCE-ID overrides in place. `zone` reads floating times and unknown non-IANA TZIDs.
 * Throws on a malformed feed (ical.js decodes values like RRULE while parsing).
 */
export function parseIcs(text: string, from: Date, to: Date, zone: string): FeedOccurrence[] {
  const lo = from.getTime();
  const hi = to.getTime();
  const out: FeedOccurrence[] = [];
  const add = (ev: ICAL.Event, start: number, end: number, recurring: boolean) => {
    if (start < hi && (end > lo || start >= lo)) {
      out.push({
        uid: ev.uid, title: ev.summary ?? '', notes: ev.description ?? null, location: ev.location ?? null,
        start: new Date(start), end: new Date(end), all_day: ev.startDate.isDate, recurring,
      });
    }
  };

  // An overridden instance is emitted from its own VEVENT, so one moved into (or out of) the range
  // lands where it moved to; the series skips its original slot.
  const events = new ICAL.Component(ICAL.parse(text)).getAllSubcomponents('vevent').map((c) => new ICAL.Event(c));
  const overridden = new Set(
    events.filter((ev) => ev.isRecurrenceException())
      .map((ev) => `${ev.uid} ${at(ev.recurrenceId, tzidOf(ev, 'recurrence-id'), zone)}`),
  );

  let budget = STEP_BUDGET;
  for (const ev of events) {
    if (ev.component.getFirstPropertyValue('status') === 'CANCELLED') continue;
    const tzid = tzidOf(ev, 'dtstart');
    const start = at(ev.startDate, tzid, zone);
    const end = at(ev.endDate, tzidOf(ev, 'dtend'), zone);
    if (ev.isRecurrenceException() || !ev.isRecurring()) {
      add(ev, start, end, ev.isRecurrenceException());
      continue;
    }
    const it = ev.iterator();
    for (let t = it.next(); t && budget-- > 0; t = it.next()) {
      const s = at(t, tzid, zone);
      if (s >= hi) break;
      if (!overridden.has(`${ev.uid} ${s}`)) add(ev, s, s + end - start, true);
    }
  }
  return out;
}

/** A native calendar as ICS: one-off events in UTC, all-day as dates, series in TZID wall time + RRULE as stored. */
export function toIcs(name: string, events: ExportEvent[]): string {
  const cal = new ICAL.Component('vcalendar');
  cal.addPropertyWithValue('prodid', '-//BBFF//Calendar//EN');
  cal.addPropertyWithValue('version', '2.0');
  cal.addPropertyWithValue('x-wr-calname', name);
  for (const e of events) {
    const v = new ICAL.Component('vevent');
    v.addPropertyWithValue('uid', e.id);
    v.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(e.updated_at), true));
    v.addPropertyWithValue('summary', e.title);
    if (e.notes) v.addPropertyWithValue('description', e.notes);
    if (e.location) v.addPropertyWithValue('location', e.location);
    for (const [prop, iso] of [['dtstart', e.starts_at], ['dtend', e.ends_at]]) {
      const ms = Date.parse(iso);
      if (e.all_day) v.addPropertyWithValue(prop, wallTime(ms, true));
      else if (!e.rrule) v.addPropertyWithValue(prop, ICAL.Time.fromJSDate(new Date(ms), true));
      else v.addPropertyWithValue(prop, wallTime(utcToWall(ms, e.timezone), false)).setParameter('tzid', e.timezone);
    }
    if (e.rrule) v.addPropertyWithValue('rrule', ICAL.Recur.fromString(e.rrule));
    cal.addSubcomponent(v);
  }
  return cal.toString();
}
