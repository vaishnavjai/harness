import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createBbffDataClient,
  getBbffDataClient,
  BbffDataError,
  type BbffDataClient,
} from "@/app/lib/bbff-data";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";
import { sessionUserId } from "@/app/lib/bbff-personas";
import {
  createCalendar as storeCreateCalendar,
  createEvent as storeCreateEvent,
  deleteCalendar as storeDeleteCalendar,
  deleteEvent as storeDeleteEvent,
  ensureDefaultCalendar,
  getUserTimezone,
  listCalendarPeople,
  listCalendars,
  listOccurrences,
  removeMember as storeRemoveMember,
  saveUserTimezone,
  setMemberRole as storeSetMemberRole,
  shareCalendar as storeShareCalendar,
  updateCalendar as storeUpdateCalendar,
  updateEvent as storeUpdateEvent,
  type Calendar,
  type CalendarPerson,
  type OccurrenceItem,
} from "@/app/lib/calendar/store";
import {
  dayKeys,
  eventFormValues,
  monthGrid,
  todayKey,
  type EventRow,
  type EventWrite,
} from "@/app/lib/calendar/view";
import { isTimeZone } from "@/app/lib/calendar/recurrence";
import type { CalendarItem, Chip, EventForms, ReminderChip } from "./types";

export type UseCalendarOptions = {
  tokenProvider?: AccessTokenProvider;
  client?: BbffDataClient;
  now?: number | Date | (() => number);
  initialMonth?: string;
};

export type CalendarStatus = "loading" | "ready" | "error";

export type UseCalendarResult = {
  status: CalendarStatus;
  error: unknown;
  userId: string | null;
  tz: string;
  month: string;
  today: string;
  days: string[];
  calendars: CalendarItem[];
  chips: Chip[];
  reminders: ReminderChip[];
  forms: EventForms;
  writable: CalendarItem[];
  setMonth: (month: string) => void;
  reload: () => Promise<void>;
  createEvent: (row: EventWrite) => Promise<EventRow>;
  updateEvent: (id: string, patch: Partial<EventWrite>) => Promise<EventRow[]>;
  deleteEvent: (id: string) => Promise<void>;
  createCalendar: (input: { name: string; color: string }) => Promise<Calendar>;
  updateCalendar: (id: string, patch: { name?: string; color?: string }) => Promise<void>;
  deleteCalendar: (id: string) => Promise<void>;
  shareCalendar: (calendarId: string, email: string, role: "viewer" | "editor") => Promise<void>;
  setMemberRole: (calendarId: string, memberUserId: string, role: "viewer" | "editor") => Promise<void>;
  removeMember: (calendarId: string, memberUserId: string) => Promise<void>;
  leaveCalendar: (calendarId: string) => Promise<void>;
};

type ReminderRow = {
  id: string;
  message: string | null;
  reminder_type: string;
  fire_at: string;
};

export function useCalendar(options?: UseCalendarOptions): UseCalendarResult {
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );

  const client = useMemo(() => {
    if (options?.client) return options.client;
    if (options?.tokenProvider) return createBbffDataClient({ tokenProvider: options.tokenProvider });
    return getBbffDataClient();
  }, [options?.client, options?.tokenProvider]);

  const getNow = useCallback((): number => {
    if (typeof options?.now === "function") return options.now();
    if (options?.now instanceof Date) return options.now.getTime();
    if (typeof options?.now === "number") return options.now;
    return Date.now();
  }, [options?.now]);

  const [tz, setTz] = useState<string>("UTC");
  const today = useMemo(() => todayKey(tz, getNow()), [tz, getNow]);

  const [month, setMonth] = useState<string>(() => {
    if (options?.initialMonth && /^(19[7-9]\d|20\d\d|2100)-(0[1-9]|1[0-2])$/.test(options.initialMonth)) {
      return options.initialMonth;
    }
    return todayKey("UTC", getNow()).slice(0, 7);
  });

  const [status, setStatus] = useState<CalendarStatus>("loading");
  const [error, setError] = useState<unknown>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [calendars, setCalendars] = useState<CalendarItem[]>([]);
  const [chips, setChips] = useState<Chip[]>([]);
  const [reminders, setReminders] = useState<ReminderChip[]>([]);
  const [forms, setForms] = useState<EventForms>({});

  const generation = useRef(0);
  const tzSyncedRef = useRef(false);

  const reload = useCallback(async () => {
    const currentGen = ++generation.current;
    setStatus("loading");
    setError(null);

    try {
      const session = await tokenProvider.getSession();
      const currentUserId = sessionUserId(session);
      if (!currentUserId) {
        throw new BbffDataError("unauthorized", 401);
      }
      setUserId(currentUserId);

      // Timezone resolution and silent sync
      let activeTz = tz;
      if (!tzSyncedRef.current) {
        let storedTz: string | null = null;
        try {
          storedTz = await getUserTimezone(currentUserId, client);
        } catch {
          storedTz = null;
        }

        if (storedTz && isTimeZone(storedTz)) {
          activeTz = storedTz;
          setTz(storedTz);
        } else {
          const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
          if (sysTz && isTimeZone(sysTz)) {
            try {
              await saveUserTimezone(currentUserId, sysTz, client);
              activeTz = sysTz;
              setTz(sysTz);
            } catch {
              // fallback to activeTz
            }
          }
        }
        tzSyncedRef.current = true;
      }

      // Lazy default "Personal" calendar
      await ensureDefaultCalendar(currentUserId, client);

      // Compute grid range
      const grid = monthGrid(month, activeTz);

      // Concurrent queries
      const [cals, occurrencesResult, peopleRows, reminderRows] = await Promise.all([
        listCalendars(currentUserId, client),
        listOccurrences(grid.from, grid.to, client),
        listCalendarPeople(client).catch(() => [] as CalendarPerson[]),
        client
          .select<ReminderRow>("reminders", {
            columns: ["id", "message", "reminder_type", "fire_at"],
            filters: {
              active: { eq: true },
              fire_at: { gte: grid.from.toISOString(), lt: grid.to.toISOString() },
            },
          })
          .catch(() => [] as ReminderRow[]),
      ]);

      if (currentGen !== generation.current) return;

      const nativeCals = cals.filter((c) => c.kind === "native");
      const items: CalendarItem[] = nativeCals.map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color,
        kind: c.kind,
        is_default: c.is_default,
        role: c.role,
        owner_email: peopleRows.find((p) => p.calendar_id === c.id && p.role === "owner")?.email ?? null,
        members:
          c.role === "owner" ? peopleRows.filter((p) => p.calendar_id === c.id && p.role !== "owner") : [],
        feed_url: null,
        import_error: null,
      }));

      const writableCals = items.filter((c) => c.kind === "native" && c.role !== "viewer");
      const writableSet = new Set(writableCals.map((c) => c.id));

      const timeFormat = new Intl.DateTimeFormat("en-US", {
        timeZone: activeTz,
        hour: "numeric",
        minute: "2-digit",
      });

      const nextChips: Chip[] = occurrencesResult.occurrences
        .map(({ event: e, start, end }) => ({
          event_id: e.id,
          calendar_id: e.calendar_id,
          title: e.title,
          location: e.location,
          all_day: e.all_day,
          recurring: !!e.rrule,
          start,
          end,
          key: `${e.calendar_id}:${e.id}:${start.getTime()}`,
          sort: e.all_day ? 0 : start.getTime(),
          time: e.all_day ? "All day" : `${timeFormat.format(start)} – ${timeFormat.format(end)}`,
          days: dayKeys(start, end, e.all_day, activeTz),
        }))
        .sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title) || a.key.localeCompare(b.key));

      const nextForms: EventForms = Object.fromEntries(
        occurrencesResult.events.map((e) => [
          e.id,
          { ...eventFormValues(e), editable: writableSet.has(e.calendar_id) },
        ]),
      );

      const nextReminders: ReminderChip[] = (reminderRows ?? []).map((r) => {
        const fireDate = new Date(r.fire_at);
        return {
          id: r.id,
          text: r.message ?? r.reminder_type,
          time: timeFormat.format(fireDate),
          day: dayKeys(fireDate, fireDate, false, activeTz)[0] ?? "",
        };
      });

      setDays(grid.days);
      setCalendars(items);
      setChips(nextChips);
      setForms(nextForms);
      setReminders(nextReminders);
      setStatus("ready");
      setError(null);
    } catch (err) {
      if (currentGen === generation.current) {
        setStatus("error");
        setError(err);
      }
    }
  }, [client, month, tokenProvider, tz]);

  // Initial load & month change
  useEffect(() => {
    reload();
  }, [reload]);

  // Focus refresh (Q25)
  useEffect(() => {
    const onFocus = () => {
      reload();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
      return () => window.removeEventListener("focus", onFocus);
    }
  }, [reload]);

  // Session user switch
  useEffect(() => {
    let active = true;
    let knownUserId: string | null | undefined;
    tokenProvider.getSession().then(
      (session) => {
        if (active && knownUserId === undefined) {
          knownUserId = sessionUserId(session);
        }
      },
      () => undefined,
    );

    const unsubscribe = tokenProvider.subscribe((session) => {
      const next = sessionUserId(session);
      if (next === knownUserId) return;
      knownUserId = next;
      tzSyncedRef.current = false;
      reload();
    });

    return () => {
      active = false;
      generation.current++;
      unsubscribe();
    };
  }, [reload, tokenProvider]);

  const writable = useMemo(
    () => calendars.filter((c) => c.kind === "native" && c.role !== "viewer"),
    [calendars],
  );

  const createEvent = useCallback(
    async (row: EventWrite): Promise<EventRow> => {
      const res = await storeCreateEvent(row, userId ?? undefined, client);
      await reload();
      return res;
    },
    [client, reload, userId],
  );

  const updateEvent = useCallback(
    async (id: string, patch: Partial<EventWrite>): Promise<EventRow[]> => {
      const res = await storeUpdateEvent(id, patch, client);
      await reload();
      return res;
    },
    [client, reload],
  );

  const deleteEvent = useCallback(
    async (id: string): Promise<void> => {
      await storeDeleteEvent(id, client);
      await reload();
    },
    [client, reload],
  );

  const createCalendar = useCallback(
    async (input: { name: string; color: string }): Promise<Calendar> => {
      const res = await storeCreateCalendar(
        { ...input, kind: "native", owner_id: userId ?? undefined },
        client,
      );
      await reload();
      return res;
    },
    [client, reload, userId],
  );

  const updateCalendar = useCallback(
    async (id: string, patch: { name?: string; color?: string }): Promise<void> => {
      await storeUpdateCalendar(id, patch, client);
      await reload();
    },
    [client, reload],
  );

  const deleteCalendar = useCallback(
    async (id: string): Promise<void> => {
      await storeDeleteCalendar(id, client);
      await reload();
    },
    [client, reload],
  );

  const shareCalendar = useCallback(
    async (calendarId: string, email: string, role: "viewer" | "editor"): Promise<void> => {
      await storeShareCalendar(calendarId, email, role, client);
      await reload();
    },
    [client, reload],
  );

  const setMemberRole = useCallback(
    async (calendarId: string, memberUserId: string, role: "viewer" | "editor"): Promise<void> => {
      await storeSetMemberRole(calendarId, memberUserId, role, client);
      await reload();
    },
    [client, reload],
  );

  const removeMember = useCallback(
    async (calendarId: string, memberUserId: string): Promise<void> => {
      await storeRemoveMember(calendarId, memberUserId, client);
      await reload();
    },
    [client, reload],
  );

  const leaveCalendar = useCallback(
    async (calendarId: string): Promise<void> => {
      if (!userId) throw new BbffDataError("unauthorized", 401);
      await storeRemoveMember(calendarId, userId, client);
      await reload();
    },
    [client, reload, userId],
  );

  return {
    status,
    error,
    userId,
    tz,
    month,
    today,
    days,
    calendars,
    chips,
    reminders,
    forms,
    writable,
    setMonth,
    reload,
    createEvent,
    updateEvent,
    deleteEvent,
    createCalendar,
    updateCalendar,
    deleteCalendar,
    shareCalendar,
    setMemberRole,
    removeMember,
    leaveCalendar,
  };
}
