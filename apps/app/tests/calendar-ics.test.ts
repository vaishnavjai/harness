import { describe, expect, test } from 'bun:test';
import { parseIcs, toIcs, type ExportEvent } from '../src/app/lib/calendar/ics';
import { expand } from '../src/app/lib/calendar/recurrence';

// Shaped like a Google Calendar secret iCal feed.
const FEED = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Google Inc//Google Calendar 70.9054//EN
BEGIN:VTIMEZONE
TZID:America/New_York
BEGIN:DAYLIGHT
TZOFFSETFROM:-0500
TZOFFSETTO:-0400
TZNAME:EDT
DTSTART:19700308T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
TZNAME:EST
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:standup@example.com
DTSTART;TZID=America/New_York:20261026T090000
DTEND;TZID=America/New_York:20261026T093000
RRULE:FREQ=WEEKLY;BYDAY=MO
EXDATE;TZID=America/New_York:20261102T090000
SUMMARY:Standup
END:VEVENT
BEGIN:VEVENT
UID:standup@example.com
RECURRENCE-ID;TZID=America/New_York:20261109T090000
DTSTART;TZID=America/New_York:20261110T140000
DTEND;TZID=America/New_York:20261110T143000
SUMMARY:Standup (moved)
END:VEVENT
BEGIN:VEVENT
UID:holiday@example.com
DTSTART;VALUE=DATE:20261111
DTEND;VALUE=DATE:20261112
SUMMARY:Holiday
END:VEVENT
END:VCALENDAR
`.replace(/\n/g, '\r\n');

const list = (from: string, to: string) =>
  parseIcs(FEED, new Date(from), new Date(to), 'UTC')
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .map((o) => `${o.start.toISOString()} ${o.end.toISOString()} ${o.title}${o.all_day ? ' (all day)' : ''}`);

describe('calendar ics', () => {
  test('feed: VTIMEZONE across DST, EXDATE removed, RECURRENCE-ID moved, all-day', () => {
    expect(list('2026-10-26T00:00:00Z', '2026-11-24T00:00:00Z')).toEqual([
      '2026-10-26T13:00:00.000Z 2026-10-26T13:30:00.000Z Standup',
      // Nov 2 is EXDATEd; Nov 9 moved to Nov 10 14:00 EST.
      '2026-11-10T19:00:00.000Z 2026-11-10T19:30:00.000Z Standup (moved)',
      '2026-11-11T00:00:00.000Z 2026-11-12T00:00:00.000Z Holiday (all day)',
      '2026-11-16T14:00:00.000Z 2026-11-16T14:30:00.000Z Standup',
      '2026-11-23T14:00:00.000Z 2026-11-23T14:30:00.000Z Standup',
    ]);
  });

  test('feed: an instance moved into the range from outside it is found', () => {
    expect(list('2026-11-10T00:00:00Z', '2026-11-11T00:00:00Z')).toEqual([
      '2026-11-10T19:00:00.000Z 2026-11-10T19:30:00.000Z Standup (moved)',
    ]);
  });

  test('export round-trip: toIcs then parseIcs reproduces expand()', () => {
    const base = { notes: null, location: null, updated_at: '2026-10-16T00:00:00Z' };
    const events: ExportEvent[] = [
      {
        ...base,
        id: 'a',
        title: 'Gym',
        timezone: 'America/New_York',
        all_day: false,
        starts_at: '2026-10-27T22:00:00Z',
        ends_at: '2026-10-27T23:30:00Z',
        rrule: 'FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261120T000000Z',
      },
      {
        ...base,
        id: 'b',
        title: 'Trip',
        timezone: 'Asia/Kolkata',
        all_day: true,
        starts_at: '2026-11-05T00:00:00Z',
        ends_at: '2026-11-07T00:00:00Z',
        rrule: 'FREQ=MONTHLY;COUNT=2',
      },
      {
        ...base,
        id: 'c',
        title: 'Dentist; 2nd, floor',
        notes: 'Bring card\nand forms',
        location: 'Main St, 4',
        timezone: 'Asia/Kolkata',
        all_day: false,
        starts_at: '2026-11-03T09:30:00Z',
        ends_at: '2026-11-03T10:00:00Z',
        rrule: null,
      },
    ];
    const from = new Date('2026-10-01T00:00:00Z');
    const to = new Date('2027-01-01T00:00:00Z');
    const ics = toIcs('Personal', events);
    expect(ics).toMatch(/DTSTART;TZID=America\/New_York:20261027T180000\r\n/);
    expect(ics).toMatch(/DTSTART;VALUE=DATE:20261105\r\n/);
    expect(ics).toMatch(/DTSTART:20261103T093000Z\r\n/);

    const fmt = (id: string, s: Date, e: Date) => `${id} ${s.toISOString()} ${e.toISOString()}`;
    const expected = events.flatMap((e) => expand(e, from, to).map((o) => fmt(e.id, o.start, o.end))).sort();
    const parsed = parseIcs(ics, from, to, 'UTC');
    expect(parsed.map((o) => fmt(o.uid, o.start, o.end)).sort()).toEqual(expected);
    expect(expected.length).toBe(8 + 2 + 1);

    const dentist = parsed.find((o) => o.uid === 'c');
    expect([dentist?.title, dentist?.notes, dentist?.location]).toEqual([
      events[2].title,
      events[2].notes,
      events[2].location,
    ]);
  });
});
