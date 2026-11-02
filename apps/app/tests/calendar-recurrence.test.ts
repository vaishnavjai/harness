import { describe, expect, test } from 'bun:test';
import { expand, rruleError, wallToUtc, type Occurrence, type Series } from '../src/app/lib/calendar/recurrence';

const starts = (occ: Occurrence[]) => occ.map((o) => o.start.toISOString());
const between = (ev: Series, from: string, to: string) => expand(ev, new Date(from), new Date(to));
const timed = (starts_at: string, ends_at: string, timezone: string, rrule: string): Series =>
  ({ starts_at, ends_at, all_day: false, timezone, rrule });

describe('calendar recurrence', () => {
  test('wallToUtc: spring-forward gap, fall-back fold, positive offset', () => {
    const ny = 'America/New_York';
    // 02:30 doesn't exist on 2026-03-08: read with the pre-gap offset (-05:00) = 03:30 EDT.
    expect(new Date(wallToUtc(Date.UTC(2026, 2, 8, 2, 30), ny)).toISOString()).toBe('2026-03-08T07:30:00.000Z');
    // 01:30 happens twice on 2026-11-01: the first one (EDT).
    expect(new Date(wallToUtc(Date.UTC(2026, 10, 1, 1, 30), ny)).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(new Date(wallToUtc(Date.UTC(2026, 0, 1, 9), 'Asia/Kolkata')).toISOString()).toBe('2026-01-01T03:30:00.000Z');
  });

  test('weekly 09:00 New York stays 09:00 across the March and November DST changes', () => {
    const ev = timed('2026-03-02T14:00:00Z', '2026-03-02T15:00:00Z', 'America/New_York', 'FREQ=WEEKLY');
    expect(starts(between(ev, '2026-03-01T00:00:00Z', '2026-03-17T00:00:00Z'))).toEqual([
      '2026-03-02T14:00:00.000Z', '2026-03-09T13:00:00.000Z', '2026-03-16T13:00:00.000Z',
    ]);
    const fall = between(ev, '2026-10-25T00:00:00Z', '2026-11-10T00:00:00Z');
    expect(starts(fall)).toEqual(['2026-10-26T13:00:00.000Z', '2026-11-02T14:00:00.000Z', '2026-11-09T14:00:00.000Z']);
    expect(fall.every((o) => o.end.getTime() - o.start.getTime() === 3_600_000)).toBe(true);
  });

  test('weekly BYDAY with INTERVAL', () => {
    const ev = timed('2026-10-05T09:00:00Z', '2026-10-05T10:00:00Z', 'UTC', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH');
    expect(starts(between(ev, '2026-10-01T00:00:00Z', '2026-10-24T00:00:00Z'))).toEqual([
      '2026-10-05T09:00:00.000Z', '2026-10-08T09:00:00.000Z', '2026-10-19T09:00:00.000Z', '2026-10-22T09:00:00.000Z',
    ]);
  });

  test('MONTHLY on the 31st skips shorter months (RFC 5545)', () => {
    const ev = timed('2026-01-31T15:00:00Z', '2026-01-31T16:00:00Z', 'America/New_York', 'FREQ=MONTHLY;COUNT=4');
    expect(starts(between(ev, '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'))).toEqual([
      '2026-01-31T15:00:00.000Z', '2026-03-31T14:00:00.000Z', '2026-05-31T14:00:00.000Z', '2026-07-31T14:00:00.000Z',
    ]);
  });

  test('COUNT counts from DTSTART even when the range starts later', () => {
    const ev = timed('2026-10-01T09:00:00Z', '2026-10-01T10:00:00Z', 'UTC', 'FREQ=DAILY;COUNT=3');
    expect(starts(between(ev, '2026-10-02T00:00:00Z', '2026-10-31T00:00:00Z'))).toEqual([
      '2026-10-02T09:00:00.000Z', '2026-10-03T09:00:00.000Z',
    ]);
  });

  test('UNTIL is an inclusive UTC instant, also east of UTC', () => {
    // 09:00 IST = 03:30Z; ical.js alone would compare UNTIL against floating 09:00 and drop Oct 3.
    const ev = timed('2026-10-01T03:30:00Z', '2026-10-01T04:30:00Z', 'Asia/Kolkata', 'FREQ=DAILY;UNTIL=20261003T033000Z');
    expect(starts(between(ev, '2026-09-01T00:00:00Z', '2026-12-01T00:00:00Z'))).toEqual([
      '2026-10-01T03:30:00.000Z', '2026-10-02T03:30:00.000Z', '2026-10-03T03:30:00.000Z',
    ]);
  });

  test('all-day series repeats on UTC dates regardless of timezone, end exclusive', () => {
    const ev: Series = {
      starts_at: '2026-10-16T00:00:00Z', ends_at: '2026-10-17T00:00:00Z', all_day: true,
      timezone: 'Pacific/Auckland', rrule: 'FREQ=WEEKLY;UNTIL=20261030',
    };
    const occ = between(ev, '2026-10-01T00:00:00Z', '2026-12-01T00:00:00Z');
    expect(starts(occ)).toEqual(['2026-10-16T00:00:00.000Z', '2026-10-23T00:00:00.000Z', '2026-10-30T00:00:00.000Z']);
    expect(occ[2].end.toISOString()).toBe('2026-10-31T00:00:00.000Z');
  });

  test('one-off event: overlap with the range', () => {
    const ev: Series = { ...timed('2026-10-16T09:00:00Z', '2026-10-16T10:00:00Z', 'UTC', ''), rrule: null };
    expect(between(ev, '2026-10-16T09:30:00Z', '2026-10-17T00:00:00Z').length).toBe(1);
    expect(between(ev, '2026-10-16T10:00:00Z', '2026-10-17T00:00:00Z').length).toBe(0);
    expect(between(ev, '2026-10-15T00:00:00Z', '2026-10-16T09:00:00Z').length).toBe(0);
  });

  test('rruleError accepts the Q4 subset and rejects the rest', () => {
    expect(rruleError('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10', false)).toBeNull();
    expect(rruleError('FREQ=DAILY;UNTIL=20261231T235959Z', false)).toBeNull();
    expect(rruleError('FREQ=MONTHLY;UNTIL=20261231', true)).toBeNull();
    for (const [bad, allDay] of [
      ['FREQ=YEARLY', false],
      ['FREQ=HOURLY', false],
      ['FREQ=MONTHLY;BYDAY=MO', false],
      ['FREQ=WEEKLY;BYDAY=1MO', false],
      ['FREQ=DAILY;BYMONTHDAY=1', false],
      ['FREQ=DAILY;COUNT=2;UNTIL=20261231T000000Z', false],
      ['FREQ=DAILY;UNTIL=20261231', false],
      ['FREQ=DAILY;UNTIL=20261231T000000Z', true],
      ['FREQ=DAILY;UNTIL=20260231T000000Z', false],
      ['FREQ=DAILY;INTERVAL=0', false],
      ['FREQ=DAILY;COUNT=0', false],
      ['FREQ=DAILY;FREQ=DAILY', false],
      ['RRULE:FREQ=DAILY', false],
      ['freq=daily', false],
      ['', false],
    ] as const) {
      expect(rruleError(bad, allDay)).not.toBeNull();
    }
  });
});
