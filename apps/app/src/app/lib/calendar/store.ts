import { getBbffDataClient, type BbffDataClient, type BbffFilters } from '../bbff-data';
import { expand, isTimeZone } from './recurrence';
import type { EventRow, EventWrite } from './view';

export type Role = 'owner' | 'editor' | 'viewer';

export type Calendar = {
  id: string;
  owner_id: string;
  name: string;
  color: string;
  kind: 'native' | 'ics';
  is_default: boolean;
  role: Role;
};

export type CalendarPerson = {
  calendar_id: string;
  user_id: string;
  email: string;
  role: Role;
};

export type CalendarFeed = {
  calendar_id: string;
  token: string;
};

export type OccurrenceItem = {
  event: EventRow;
  start: Date;
  end: Date;
};

const EVENT_COLUMNS = ['id', 'calendar_id', 'title', 'notes', 'location', 'starts_at', 'ends_at', 'all_day', 'timezone', 'rrule'];

/**
 * Creates the default "Personal" calendar lazily on first use.
 *
 * Allowed role: Any authenticated user.
 * Enforcing RLS policy: `calendars_select` (for read) and `calendars_insert` (for insert with owner_id = auth.uid()).
 * The unique partial index `calendars_one_default` ensures idempotency on concurrent first loads.
 */
export async function ensureDefaultCalendar(
  userId: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  const existing = await client.maybeSingle<{ id: string }>('calendars', {
    columns: 'id',
    filters: {
      owner_id: { eq: userId },
      is_default: { eq: true },
    },
  });
  if (existing) return;
  try {
    await client.insert('calendars', { owner_id: userId, name: 'Personal', is_default: true });
  } catch {
    // A concurrent first load may win this insert; the one-default unique index turns ours into a no-op.
  }
}

/**
 * Returns every calendar visible to the user, with their effective role ('owner' | 'editor' | 'viewer').
 *
 * Allowed role: Any authenticated user.
 * Enforcing RLS policy: `calendars_select` (owner_id = auth.uid() or calendar_role(id, auth.uid()) is not null)
 * and `calendar_members_select` (user_id = auth.uid() or owner).
 */
export async function listCalendars(
  userId: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<Calendar[]> {
  const [cals, mine] = await Promise.all([
    client.select<Omit<Calendar, 'role'>>('calendars', {
      columns: ['id', 'owner_id', 'name', 'color', 'kind', 'is_default'],
      order: { column: 'created_at', ascending: true },
    }),
    client.select<{ calendar_id: string; role: Role }>('calendar_members', {
      columns: ['calendar_id', 'role'],
      filters: { user_id: { eq: userId } },
    }),
  ]);
  const roles = new Map(mine.map((m) => [m.calendar_id, m.role]));
  return cals.map((c) => ({
    ...c,
    role: c.owner_id === userId ? 'owner' : roles.get(c.id) ?? 'viewer',
  }));
}

/**
 * Lists occurrences of events on visible calendars (or filtered by `calendarIds`) overlapping [from, to).
 *
 * Allowed role: Any authenticated user with a role on the calendar (viewer, editor, or owner).
 * Enforcing RLS policy: `calendar_events_select` (calendar_role(calendar_id, auth.uid()) is not null).
 */
export async function listOccurrences(
  from: Date,
  to: Date,
  calendarIdsOrClient?: string[] | BbffDataClient,
  client?: BbffDataClient,
): Promise<{ events: EventRow[]; occurrences: OccurrenceItem[] }> {
  let calendarIds: string[] | undefined;
  let dataClient: BbffDataClient;

  if (Array.isArray(calendarIdsOrClient)) {
    calendarIds = calendarIdsOrClient;
    dataClient = client ?? getBbffDataClient();
  } else if (calendarIdsOrClient && typeof calendarIdsOrClient === 'object' && 'select' in calendarIdsOrClient) {
    calendarIds = undefined;
    dataClient = calendarIdsOrClient;
  } else {
    calendarIds = undefined;
    dataClient = client ?? getBbffDataClient();
  }

  const filters: BbffFilters = {
    starts_at: { lt: to.toISOString() },
  };
  if (calendarIds && calendarIds.length > 0) {
    filters.calendar_id = { in: calendarIds };
  }
  const events = await dataClient.select<EventRow>('calendar_events', {
    columns: EVENT_COLUMNS,
    filters,
    or: `rrule.not.is.null,ends_at.gte.${from.toISOString()}`,
  });
  return {
    events,
    occurrences: events.flatMap((event) => expand(event, from, to).map((o) => ({ event, ...o }))),
  };
}

/**
 * Creates an event on a native calendar.
 *
 * Allowed role: Owner or editor of the target calendar.
 * Enforcing RLS policy: `calendar_events_write` (calendar_role in ('owner', 'editor') and kind = 'native').
 */
export async function createEvent(
  row: EventWrite,
  userId?: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<EventRow> {
  const insertPayload = userId ? { ...row, created_by: userId } : row;
  const created = await client.insert<EventRow>('calendar_events', insertPayload);
  return created[0];
}

/**
 * Updates an event (whole series) by id.
 *
 * Allowed role: Owner or editor of the calendar.
 * Enforcing RLS policy: `calendar_events_write` (calendar_role in ('owner', 'editor') and kind = 'native').
 */
export async function updateEvent(
  eventId: string,
  patch: Partial<EventWrite>,
  client: BbffDataClient = getBbffDataClient(),
): Promise<EventRow[]> {
  return client.update<EventRow>(
    'calendar_events',
    { ...patch, updated_at: new Date().toISOString() },
    { filters: { id: { eq: eventId } } },
  );
}

/**
 * Deletes an event (whole series) by id.
 *
 * Allowed role: Owner or editor of the calendar.
 * Enforcing RLS policy: `calendar_events_write` (calendar_role in ('owner', 'editor') and kind = 'native').
 */
export async function deleteEvent(
  eventId: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  await client.delete('calendar_events', {
    filters: { id: { eq: eventId } },
  });
}

/**
 * Saves an event: creates a new event or updates an existing event when `eventId` is provided.
 *
 * Allowed role: Owner or editor of the calendar.
 * Enforcing RLS policy: `calendar_events_write` (calendar_role in ('owner', 'editor') and kind = 'native').
 */
export async function saveEvent(
  row: EventWrite,
  eventId?: string,
  userId?: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<EventRow> {
  if (eventId) {
    const updated = await updateEvent(eventId, row, client);
    return updated[0];
  }
  return createEvent(row, userId, client);
}

/**
 * Creates a new calendar for the authenticated user.
 *
 * Allowed role: Any authenticated user.
 * Enforcing RLS policy: `calendars_insert` (owner_id = auth.uid()).
 */
export async function createCalendar(
  input: { name: string; color: string; kind?: 'native' | 'ics'; owner_id?: string },
  client: BbffDataClient = getBbffDataClient(),
): Promise<Calendar> {
  const created = await client.insert<Calendar>('calendars', {
    name: input.name,
    color: input.color,
    kind: input.kind ?? 'native',
    ...(input.owner_id ? { owner_id: input.owner_id } : {}),
  });
  return created[0];
}

/**
 * Updates calendar name and/or color.
 *
 * Allowed role: Calendar owner only.
 * Enforcing RLS policy: `calendars_update` (owner_id = auth.uid()).
 */
export async function updateCalendar(
  calendarId: string,
  patch: { name?: string; color?: string },
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  await client.update(
    'calendars',
    { ...patch, updated_at: new Date().toISOString() },
    { filters: { id: { eq: calendarId } } },
  );
}

/**
 * Renames a calendar.
 *
 * Allowed role: Calendar owner only.
 * Enforcing RLS policy: `calendars_update` (owner_id = auth.uid()).
 */
export async function renameCalendar(
  calendarId: string,
  name: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  return updateCalendar(calendarId, { name }, client);
}

/**
 * Recolors a calendar.
 *
 * Allowed role: Calendar owner only.
 * Enforcing RLS policy: `calendars_update` (owner_id = auth.uid()).
 */
export async function recolorCalendar(
  calendarId: string,
  color: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  return updateCalendar(calendarId, { color }, client);
}

/**
 * Deletes a calendar and all its events/members cascade.
 *
 * Allowed role: Calendar owner only.
 * Enforcing RLS policy: `calendars_delete` (owner_id = auth.uid()).
 */
export async function deleteCalendar(
  calendarId: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  await client.delete('calendars', {
    filters: { id: { eq: calendarId } },
  });
}

/**
 * Saves a calendar: creates if no `id` is given, otherwise updates name and color.
 *
 * Allowed role: Authenticated user for insert; Calendar owner for update.
 * Enforcing RLS policy: `calendars_insert` / `calendars_update`.
 */
export async function saveCalendar(
  input: { id?: string; name: string; color: string; owner_id?: string },
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  if (input.id) {
    await updateCalendar(input.id, { name: input.name, color: input.color }, client);
  } else {
    await createCalendar(input, client);
  }
}

/**
 * Shares a calendar with an existing user by email.
 *
 * Allowed role: Calendar owner only.
 * Enforcing RLS / Security: Security definer SQL function `share_calendar(cal, email, role)`,
 * which checks `c.owner_id = auth.uid()` and returns void without leaking account existence.
 */
export async function shareCalendar(
  calendarId: string,
  email: string,
  role: 'viewer' | 'editor',
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  await client.rpc('share_calendar', { cal: calendarId, email, role });
}

/**
 * Lists people associated with shared calendars (owner of shared calendars, and members of owned calendars).
 *
 * Allowed role: Any authenticated user.
 * Enforcing RLS / Security: Security definer SQL function `calendar_people()`.
 */
export async function listCalendarPeople(
  client: BbffDataClient = getBbffDataClient(),
): Promise<CalendarPerson[]> {
  const people = await client.rpc<CalendarPerson[]>('calendar_people');
  return people ?? [];
}

export const calendarPeople = listCalendarPeople;

/**
 * Updates a member's role on a calendar.
 *
 * Allowed role: Calendar owner only.
 * Enforcing RLS policy: `calendar_members_update` (calendar_role(calendar_id, auth.uid()) = 'owner')
 * and column grant on `(role)` to authenticated.
 */
export async function setMemberRole(
  calendarId: string,
  userId: string,
  role: 'viewer' | 'editor',
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  await client.update(
    'calendar_members',
    { role },
    { filters: { calendar_id: { eq: calendarId }, user_id: { eq: userId } } },
  );
}

/**
 * Removes a member from a calendar, or leaves a shared calendar.
 *
 * Allowed role: Calendar owner (to remove any member) or the member themself (to leave).
 * Enforcing RLS policy: `calendar_members_delete` (user_id = auth.uid() or calendar_role(calendar_id, auth.uid()) = 'owner').
 */
export async function removeMember(
  calendarId: string,
  userId: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  await client.delete('calendar_members', {
    filters: { calendar_id: { eq: calendarId }, user_id: { eq: userId } },
  });
}

/**
 * Leaves a shared calendar. Alias for removeMember with the current user's id.
 *
 * Allowed role: The member themself.
 * Enforcing RLS policy: `calendar_members_delete` (user_id = auth.uid()).
 */
export async function leaveCalendar(
  calendarId: string,
  userId: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  return removeMember(calendarId, userId, client);
}

/**
 * Reads the user's stored timezone from user_settings.
 *
 * Allowed role: Authenticated user reading their own row.
 * Enforcing RLS policy: `user_settings_own` (auth.uid() = user_id).
 */
export async function getUserTimezone(
  userId: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<string | null> {
  const row = await client.maybeSingle<{ timezone: string | null }>('user_settings', {
    columns: 'timezone',
    filters: { user_id: { eq: userId } },
  });
  const tz = row?.timezone;
  return tz && isTimeZone(tz) ? tz : null;
}

export const getTimezone = getUserTimezone;

/**
 * Saves the user's timezone into user_settings.
 *
 * Allowed role: Authenticated user writing their own row.
 * Enforcing RLS policy: `user_settings_own` (auth.uid() = user_id) and column grant on (user_id, timezone, updated_at).
 */
export async function saveUserTimezone(
  userId: string,
  timezone: string,
  client: BbffDataClient = getBbffDataClient(),
): Promise<void> {
  if (!isTimeZone(timezone)) {
    throw new Error(`Invalid timezone: ${timezone}`);
  }
  await client.upsert(
    'user_settings',
    { user_id: userId, timezone, updated_at: new Date().toISOString() },
    { onConflict: 'user_id' },
  );
}

export const saveTimezone = saveUserTimezone;

/**
 * Lists calendar export feed tokens for calendars owned by the user.
 *
 * Allowed role: Calendar owner only.
 * Enforcing RLS policy: `calendar_feeds_owner` (calendar_role(calendar_id, auth.uid()) = 'owner').
 */
export async function listCalendarFeeds(
  client: BbffDataClient = getBbffDataClient(),
): Promise<CalendarFeed[]> {
  return client.select<CalendarFeed>('calendar_feeds', {
    columns: ['calendar_id', 'token'],
  });
}
