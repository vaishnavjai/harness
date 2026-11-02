import { describe, expect, test } from 'bun:test';
import {
  createBbffDataClient,
  type BbffDataClient,
  type BbffDataDeps,
} from '../src/app/lib/bbff-data';
import type { AccessTokenProvider } from '../src/app/lib/bbff-session';
import {
  createCalendar,
  createEvent,
  deleteCalendar,
  deleteEvent,
  ensureDefaultCalendar,
  getUserTimezone,
  leaveCalendar,
  listCalendarFeeds,
  listCalendarPeople,
  listCalendars,
  listOccurrences,
  recolorCalendar,
  removeMember,
  renameCalendar,
  saveCalendar,
  saveEvent,
  saveUserTimezone,
  setMemberRole,
  shareCalendar,
  updateCalendar,
  updateEvent,
} from '../src/app/lib/calendar/store';
import type { SupabaseSession } from '../src/app/lib/supabase-auth';

const CONFIG = {
  supabaseUrl: 'https://fake-project.supabase.test',
  supabaseAnonKey: 'fake-anon-key',
};

const SESSION: SupabaseSession = {
  accessToken: 'user-jwt-token-123',
  refreshToken: 'refresh-token-123',
  expiresAt: 4_000_000_000,
};

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function fakeFetch(responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    const next = responses.shift() ?? new Response('[]', { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { impl, calls };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeProvider(initial: SupabaseSession | null) {
  let session = initial;
  const provider: AccessTokenProvider = {
    getToken: async () => session?.accessToken ?? null,
    getSession: async () => session,
    setSession: async (next) => {
      session = next;
    },
    signOut: async () => {
      session = null;
    },
    subscribe: () => () => {},
  };
  return { provider };
}

function createTestClient(responses: Array<Response | Error>, session: SupabaseSession | null = SESSION) {
  const mockFetch = fakeFetch(responses);
  const tokenMock = fakeProvider(session);
  const dataClient = createBbffDataClient({
    fetchImpl: mockFetch.impl,
    tokenProvider: tokenMock.provider,
    config: CONFIG,
  });
  return { client: dataClient, calls: mockFetch.calls };
}

describe('calendar store', () => {
  test('(a) every read sends the signed-in user bearer token and anon key only as apikey', async () => {
    const { client, calls } = createTestClient([
      json([{ id: 'c1', owner_id: 'u1', name: 'Personal', color: 'emerald', kind: 'native', is_default: true }]),
      json([]), // calendar_members
      json([]), // occurrences
      json([{ timezone: 'America/New_York' }]), // user_settings
      json([{ calendar_id: 'c1', user_id: 'u1', email: 'u1@example.com', role: 'owner' }]), // calendar_people RPC
      json([{ calendar_id: 'c1', token: 'feed-tok' }]), // calendar_feeds
    ]);

    await listCalendars('u1', client);
    await listOccurrences(new Date('2026-10-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'), undefined, client);
    await getUserTimezone('u1', client);
    await listCalendarPeople(client);
    await listCalendarFeeds(client);

    expect(calls.length).toBe(6);
    for (const call of calls) {
      expect(call.headers.apikey).toBe('fake-anon-key');
      expect(call.headers.Authorization).toBe('Bearer user-jwt-token-123');
      expect(call.headers.Authorization).not.toContain('fake-anon-key');
      expect(call.headers.Authorization).not.toMatch(/service/i);
    }
  });

  test('(b) listing occurrences builds the exact PostgREST query the source intends', async () => {
    const { client, calls } = createTestClient([
      json([
        {
          id: 'ev-1',
          calendar_id: 'cal-1',
          title: 'Standup',
          notes: null,
          location: null,
          starts_at: '2026-10-15T13:00:00.000Z',
          ends_at: '2026-10-15T13:30:00.000Z',
          all_day: false,
          timezone: 'America/New_York',
          rrule: 'FREQ=WEEKLY;BYDAY=TH',
        },
      ]),
    ]);

    const from = new Date('2026-10-01T00:00:00.000Z');
    const to = new Date('2026-11-01T00:00:00.000Z');
    const result = await listOccurrences(from, to, ['cal-1', 'cal-2'], client);

    expect(calls).toHaveLength(1);
    const callUrl = new URL(calls[0].url);
    expect(callUrl.origin + callUrl.pathname).toBe('https://fake-project.supabase.test/rest/v1/calendar_events');
    expect(callUrl.searchParams.get('select')).toBe(
      'id,calendar_id,title,notes,location,starts_at,ends_at,all_day,timezone,rrule',
    );
    expect(callUrl.searchParams.get('starts_at')).toBe('lt.2026-11-01T00:00:00.000Z');
    expect(callUrl.searchParams.get('calendar_id')).toBe('in.("cal-1","cal-2")');
    expect(callUrl.searchParams.get('or')).toBe('(rrule.not.is.null,ends_at.gte.2026-10-01T00:00:00.000Z)');
    expect(result.events).toHaveLength(1);
    expect(result.occurrences.length).toBeGreaterThan(0);
  });

  test('(c) event update and delete always carry a filter', async () => {
    const { client, calls } = createTestClient([
      json([{ id: 'ev-1', title: 'Updated title' }]),
      json([]),
    ]);

    await updateEvent('ev-1', { title: 'Updated title' }, client);
    expect(calls[0].method).toBe('PATCH');
    const updateUrl = new URL(calls[0].url);
    expect(updateUrl.searchParams.get('id')).toBe('eq.ev-1');
    const updateBody = JSON.parse(calls[0].body ?? '{}');
    expect(updateBody.title).toBe('Updated title');
    expect(updateBody.updated_at).toBeDefined();

    await deleteEvent('ev-1', client);
    expect(calls[1].method).toBe('DELETE');
    const deleteUrl = new URL(calls[1].url);
    expect(deleteUrl.searchParams.get('id')).toBe('eq.ev-1');

    // Attempting update or delete with empty id throws bad_request before making a request
    const { client: emptyFilterClient, calls: emptyCalls } = createTestClient([]);
    let updateThrew = false;
    try {
      await emptyFilterClient.update('calendar_events', { title: 'x' }, { filters: { id: {} } });
    } catch {
      updateThrew = true;
    }
    expect(updateThrew).toBe(true);

    let deleteThrew = false;
    try {
      await emptyFilterClient.delete('calendar_events', { filters: { id: {} } });
    } catch {
      deleteThrew = true;
    }
    expect(deleteThrew).toBe(true);
    expect(emptyCalls).toHaveLength(0);
  });

  test('(d) sharing calls the RPC and treats an unknown email exactly like a known one', async () => {
    const { client, calls } = createTestClient([
      json(null), // RPC share_calendar returns void (null in JSON)
      json(null),
    ]);

    // Known email
    await shareCalendar('cal-1', 'existing@example.com', 'viewer', client);
    expect(calls[0].url).toBe('https://fake-project.supabase.test/rest/v1/rpc/share_calendar');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({
      cal: 'cal-1',
      email: 'existing@example.com',
      role: 'viewer',
    });

    // Unknown email produces identical behavior: succeeds silently, no distinction
    await shareCalendar('cal-1', 'unknown@example.com', 'editor', client);
    expect(calls[1].url).toBe('https://fake-project.supabase.test/rest/v1/rpc/share_calendar');
    expect(calls[1].method).toBe('POST');
    expect(JSON.parse(calls[1].body ?? '{}')).toEqual({
      cal: 'cal-1',
      email: 'unknown@example.com',
      role: 'editor',
    });
  });

  test('(e) default Personal calendar is created once, lazily', async () => {
    // First run: no default calendar exists
    const { client: firstClient, calls: firstCalls } = createTestClient([
      json([]), // maybeSingle returns empty array (no existing default)
      json([{ id: 'c-new', owner_id: 'u1', name: 'Personal', is_default: true }]), // insert
    ]);

    await ensureDefaultCalendar('u1', firstClient);
    expect(firstCalls).toHaveLength(2);
    expect(firstCalls[0].method).toBe('GET');
    const getUrl = new URL(firstCalls[0].url);
    expect(getUrl.searchParams.get('owner_id')).toBe('eq.u1');
    expect(getUrl.searchParams.get('is_default')).toBe('eq.true');
    expect(firstCalls[1].method).toBe('POST');
    expect(JSON.parse(firstCalls[1].body ?? '{}')).toEqual({
      owner_id: 'u1',
      name: 'Personal',
      is_default: true,
    });

    // Second run: default calendar already exists
    const { client: secondClient, calls: secondCalls } = createTestClient([
      json([{ id: 'c-existing' }]), // already has a default calendar
    ]);

    await ensureDefaultCalendar('u1', secondClient);
    expect(secondCalls).toHaveLength(1);
    expect(secondCalls[0].method).toBe('GET');
    // No POST/insert made
  });

  test('calendar CRUD, member management, timezone settings and feed tokens', async () => {
    const { client, calls } = createTestClient([
      // createCalendar
      json([{ id: 'cal-new', name: 'Work', color: 'blue', kind: 'native' }]),
      // updateCalendar
      json([{ id: 'cal-new', name: 'Work Updated', color: 'indigo' }]),
      // renameCalendar
      json([{ id: 'cal-new', name: 'Work Renamed' }]),
      // recolorCalendar
      json([{ id: 'cal-new', color: 'rose' }]),
      // deleteCalendar
      json([]),
      // setMemberRole
      json([{ calendar_id: 'cal-1', user_id: 'u2', role: 'editor' }]),
      // removeMember / leaveCalendar
      json([]),
      // saveUserTimezone
      json([{ user_id: 'u1', timezone: 'Asia/Tokyo' }]),
      // getUserTimezone
      json([{ timezone: 'Asia/Tokyo' }]),
    ]);

    await createCalendar({ name: 'Work', color: 'blue' }, client);
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({ name: 'Work', color: 'blue', kind: 'native' });

    await updateCalendar('cal-new', { name: 'Work Updated', color: 'indigo' }, client);
    expect(calls[1].method).toBe('PATCH');

    await renameCalendar('cal-new', 'Work Renamed', client);
    expect(calls[2].method).toBe('PATCH');

    await recolorCalendar('cal-new', 'rose', client);
    expect(calls[3].method).toBe('PATCH');

    await deleteCalendar('cal-new', client);
    expect(calls[4].method).toBe('DELETE');

    await setMemberRole('cal-1', 'u2', 'editor', client);
    expect(calls[5].method).toBe('PATCH');
    const memberUrl = new URL(calls[5].url);
    expect(memberUrl.searchParams.get('calendar_id')).toBe('eq.cal-1');
    expect(memberUrl.searchParams.get('user_id')).toBe('eq.u2');

    await leaveCalendar('cal-1', 'u2', client);
    expect(calls[6].method).toBe('DELETE');

    await saveUserTimezone('u1', 'Asia/Tokyo', client);
    expect(calls[7].method).toBe('POST');
    const tzUrl = new URL(calls[7].url);
    expect(tzUrl.searchParams.get('on_conflict')).toBe('user_id');

    const tz = await getUserTimezone('u1', client);
    expect(tz).toBe('Asia/Tokyo');
  });

  test('saveEvent handles both create and update', async () => {
    const { client, calls } = createTestClient([
      json([{ id: 'ev-new', title: 'New Event' }]),
      json([{ id: 'ev-new', title: 'Edited Event' }]),
    ]);

    const row = {
      calendar_id: 'cal-1',
      title: 'New Event',
      notes: null,
      location: null,
      starts_at: '2026-10-10T10:00:00.000Z',
      ends_at: '2026-10-10T11:00:00.000Z',
      all_day: false,
      timezone: 'UTC',
      rrule: null,
    };

    // No eventId -> insert
    const created = await saveEvent(row, undefined, 'u1', client);
    expect(created.id).toBe('ev-new');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body ?? '{}').created_by).toBe('u1');

    // With eventId -> update
    const updated = await saveEvent({ ...row, title: 'Edited Event' }, 'ev-new', undefined, client);
    expect(updated.title).toBe('Edited Event');
    expect(calls[1].method).toBe('PATCH');
  });
});
