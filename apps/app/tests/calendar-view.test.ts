import { describe, expect, test } from 'bun:test';
import {
  dayKeys,
  eventFormValues,
  monthGrid,
  parseEventForm,
  shiftMonth,
  type EventFormValues,
} from '../src/app/lib/calendar/view';

const form = (v: EventFormValues) => {
  const fd = new FormData();
  for (const [k, val] of Object.entries(v)) {
    if (Array.isArray(val)) val.forEach((x) => fd.append(k, x));
    else if (typeof val === 'boolean') { if (val) fd.set(k, 'on'); }
    else fd.set(k, val);
  }
  return fd;
};

const base: EventFormValues = {
  calendar_id: '00000000-0000-4000-8000-000000000001',
  title: 'Gym',
  notes: '',
  location: '',
  all_day: false,
  start_date: '2026-10-27',
  start_time: '18:00',
  end_date: '2026-10-27',
  end_time: '19:30',
  timezone: 'America/New_York',
  freq: '',
  interval: '1',
  byday: [],
  ends: 'never',
  until: '',
  count: '',
};

const row = (v: EventFormValues) => {
  const r = parseEventForm(form(v));
  if ('error' in r) throw new Error(r.error);
  return r.row;
};

describe('calendar view', () => {
  test('monthGrid: Monday-first 6x7 grid bounded at local midnight', () => {
    const g = monthGrid('2026-11', 'America/New_York');
    expect(g.days.length).toBe(42);
    expect(g.days[0]).toBe('2026-10-26'); // Nov 1 2026 is a Sunday
    expect(g.from.toISOString()).toBe('2026-10-26T04:00:00.000Z'); // EDT
    expect(g.to.toISOString()).toBe('2026-12-07T05:00:00.000Z'); // EST
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });

  test('dayKeys: timed by local date, all-day by UTC date, ends exclusive', () => {
    const at = (s: string) => new Date(s);
    // 23:00–01:00 New York crosses local midnight.
    expect(dayKeys(at('2026-10-17T03:00:00Z'), at('2026-10-17T05:00:00Z'), false, 'America/New_York')).toEqual(['2026-10-16', '2026-10-17']);
    // Ending exactly at local midnight doesn't spill into the next day.
    expect(dayKeys(at('2026-10-16T13:00:00Z'), at('2026-10-17T04:00:00Z'), false, 'America/New_York')).toEqual(['2026-10-16']);
    expect(dayKeys(at('2026-11-05T00:00:00Z'), at('2026-11-07T00:00:00Z'), true, 'Asia/Kolkata')).toEqual(['2026-11-05', '2026-11-06']);
  });

  test('event form: timed weekly series with UNTIL round-trips', () => {
    const v: EventFormValues = { ...base, freq: 'WEEKLY', byday: ['TU', 'TH'], ends: 'until', until: '2026-11-19' };
    const r = row(v);
    expect(r.starts_at).toBe('2026-10-27T22:00:00.000Z');
    expect(r.ends_at).toBe('2026-10-27T23:30:00.000Z');
    expect(r.rrule).toBe('FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261120T045959Z'); // 23:59:59 EST on Nov 19
    expect(eventFormValues({ ...r, id: 'x' })).toEqual(v);
  });

  test('event form: all-day multi-day with COUNT round-trips', () => {
    const v: EventFormValues = {
      ...base,
      all_day: true,
      start_date: '2026-11-05',
      end_date: '2026-11-06',
      start_time: '09:00',
      end_time: '10:00',
      freq: 'MONTHLY',
      interval: '2',
      ends: 'count',
      count: '3',
      notes: 'pack',
      location: 'Goa',
    };
    const r = row(v);
    expect([r.starts_at, r.ends_at, r.rrule]).toEqual([
      '2026-11-05T00:00:00.000Z',
      '2026-11-07T00:00:00.000Z',
      'FREQ=MONTHLY;INTERVAL=2;COUNT=3',
    ]);
    expect(eventFormValues({ ...r, id: 'x' })).toEqual(v);
  });

  test('event form rejects bad input', () => {
    const bad = (v: Partial<EventFormValues>) => 'error' in parseEventForm(form({ ...base, ...v }));
    expect(bad({ title: '  ' })).toBe(true);
    expect(bad({ end_time: '17:00' })).toBe(true);
    expect(bad({ start_date: '2026-02-30' })).toBe(true);
    expect(bad({ start_date: '1900-01-01', end_date: '1900-01-01' })).toBe(true);
    expect(bad({ timezone: 'Mars/Olympus' })).toBe(true);
    expect(bad({ freq: 'DAILY', ends: 'count', count: '0' })).toBe(true);
    expect(bad({ freq: 'DAILY', ends: 'until', until: '2026-10-01' })).toBe(true);
    expect(!bad({})).toBe(true);
  });
});
