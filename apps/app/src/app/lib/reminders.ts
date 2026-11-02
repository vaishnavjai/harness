// Reminders: rows of `public.reminders` for the signed-in BBFF user.
//
// The agent creates them and an n8n workflow fires and retires them. The desktop app has no
// server to receive that workflow's webhook, so it detects fires from the table itself:
// `detectFires` compares each new look at a row with the last state seen for the same id.
//
// What counts as a fire (see `detectFires`) is the most conservative reading of what the
// workflow might write. Nothing here has been checked against the live workflow or table.

import { BbffDataError, createBbffDataClient, type BbffDataDeps } from "./bbff-data";

export type ReminderRecurrence = "none" | "daily" | "weekly";

/** A reminder row with every timestamp as epoch milliseconds. */
export type BbffReminder = {
  id: string;
  reminderType: string;
  message: string | null;
  fireAt: number;
  recurrence: ReminderRecurrence;
  active: boolean;
  lastFiredAt: number | null;
  createdAt: number | null;
};

/** The newest state seen per reminder id. */
export type ReminderSnapshot = ReadonlyMap<string, BbffReminder>;

/** The recent list reaches back this far. */
export const REMINDER_RECENT_DAYS = 30;
/** Most rows the list returns (upcoming first, then recently fired). */
export const REMINDER_LIST_CAP = 200;
/** A row seen for the first time counts as freshly fired only if `last_fired_at` is this recent. */
export const REMINDER_FRESH_FIRE_MS = 120_000;
/** This computer's clock may run behind the server's: `fire_at` this far ahead still counts as due. */
export const REMINDER_CLOCK_SKEW_MS = 120_000;

/** Epoch ms of a timestamp string, also accepting the `2026-01-01 10:00:00+00` form; null if unreadable. */
export function parseReminderTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (!text) return null;
  let ms = Date.parse(text);
  if (Number.isNaN(ms)) {
    text = text.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
    ms = Date.parse(text);
  }
  return Number.isNaN(ms) ? null : ms;
}

/** Maps a database or Realtime row; null when it has no id or no readable `fire_at`. */
export function mapReminderRow(row: unknown): BbffReminder | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const fireAt = parseReminderTime(r.fire_at);
  if (!id || fireAt === null) return null;
  const type = typeof r.reminder_type === "string" ? r.reminder_type.trim() : "";
  const message = typeof r.message === "string" && r.message.trim() ? r.message : null;
  return {
    id,
    reminderType: type || "reminder",
    message,
    fireAt,
    recurrence: r.recurrence === "daily" || r.recurrence === "weekly" ? r.recurrence : "none",
    // A missing flag counts as active, so an incomplete row never looks like a retirement.
    active: r.active !== false && r.active !== "false" && r.active !== "f",
    lastFiredAt: parseReminderTime(r.last_fired_at),
    createdAt: parseReminderTime(r.created_at),
  };
}

/** Upcoming reminders first (soonest first), then the others (most recently fired first). */
export function sortReminders(reminders: readonly BbffReminder[]): BbffReminder[] {
  const when = (r: BbffReminder) => r.lastFiredAt ?? r.fireAt;
  return [...reminders].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.active ? a.fireAt - b.fireAt : when(b) - when(a);
  });
}

/** The snapshot of a first look. It never notifies: use it for the baseline. */
export function buildSnapshot(rows: readonly BbffReminder[]): Map<string, BbffReminder> {
  return new Map(rows.map((row) => [row.id, row]));
}

/** True when the fire of the occurrence due at `fire_at` is already on record. */
function occurrenceRecorded(r: BbffReminder): boolean {
  return r.lastFiredAt !== null && r.lastFiredAt >= r.fireAt;
}

function didFire(prev: BbffReminder | undefined, row: BbffReminder, now: number): boolean {
  // Never seen: created and fired between two looks.
  if (!prev) return row.lastFiredAt !== null && row.lastFiredAt >= now - REMINDER_FRESH_FIRE_MS;
  // 1. `last_fired_at` moved forward (one-shot or recurring).
  if (row.lastFiredAt !== null && (prev.lastFiredAt === null || row.lastFiredAt > prev.lastFiredAt)) return true;
  const due = prev.fireAt <= now + REMINDER_CLOCK_SKEW_MS && !occurrenceRecorded(prev);
  // 2. Retired while due, with no `last_fired_at` written.
  if (due && prev.active && !row.active && row.fireAt <= now + REMINDER_CLOCK_SKEW_MS) return true;
  // 3. A daily or weekly reminder moved on to a later `fire_at` while due, with no `last_fired_at` written.
  return due && prev.active && row.active && row.recurrence !== "none" && row.fireAt > prev.fireAt;
}

/**
 * Compares freshly read rows with the last state seen per id. Returns the reminders that
 * newly fired and the new snapshot (the old one with the rows applied; ids not in `rows` stay).
 *
 * A row fired when (in this order):
 * 1. its `last_fired_at` is newer than the one seen for that id (or none was seen), or
 * 2. it went from active to inactive while its `fire_at` is not in the future, or
 * 3. it is a daily or weekly reminder whose `fire_at` moved later although the earlier one was due.
 * Rules 2 and 3 apply only while the earlier occurrence has no `last_fired_at` on record, so a
 * workflow that writes `last_fired_at` and then `active=false` (or a later `fire_at`) fires once.
 * An id seen for the first time fires only if its `last_fired_at` is less than two minutes old.
 * A copy older than what was already seen (an older `last_fired_at`) is ignored. The same
 * `id` + `last_fired_at` is reported at most once per call.
 */
export function detectFires(
  previousById: ReadonlyMap<string, BbffReminder>,
  rows: readonly BbffReminder[],
  now: number,
): { fired: BbffReminder[]; snapshot: Map<string, BbffReminder> } {
  const snapshot = new Map(previousById);
  const fired: BbffReminder[] = [];
  const reported = new Set<string>();
  for (const row of rows) {
    const prev = snapshot.get(row.id);
    if (prev && prev.lastFiredAt !== null && (row.lastFiredAt === null || row.lastFiredAt < prev.lastFiredAt)) continue;
    if (didFire(prev, row, now)) {
      const key = `${row.id}|${row.lastFiredAt ?? `fire_at:${row.fireAt}`}`;
      if (!reported.has(key)) {
        reported.add(key);
        fired.push(row);
      }
    }
    snapshot.set(row.id, row);
  }
  return { fired, snapshot };
}

/** Reminders that fired after `since` (epoch ms), for the "while you were away" summary. */
export function firedSince(rows: readonly BbffReminder[], since: number, now: number): BbffReminder[] {
  return rows.filter((r) =>
    r.lastFiredAt !== null
      ? r.lastFiredAt > since
      : !r.active && r.fireAt > since && r.fireAt <= now + REMINDER_CLOCK_SKEW_MS,
  );
}

/** i18n key of a short message for a failed reminder call. */
export function reminderErrorKey(error: unknown): string {
  const kind = error instanceof BbffDataError ? error.kind : "server";
  return `bbff_feature.reminders.error_${kind}`;
}

export type BbffRemindersApi = {
  /** Upcoming active reminders by `fire_at`, then the last 30 days of inactive ones; at most 200 rows. */
  list(signal?: AbortSignal): Promise<BbffReminder[]>;
  /** Sets `active=false` on that one reminder. */
  markDone(id: string): Promise<BbffReminder>;
};

const TABLE = "reminders";
const COLUMNS = "id,reminder_type,message,fire_at,recurrence,active,last_fired_at,created_at";

function mapRows(rows: unknown[]): BbffReminder[] {
  return rows.flatMap((row) => {
    const mapped = mapReminderRow(row);
    return mapped ? [mapped] : [];
  });
}

/** Row-level security limits every call to the signed-in user's own rows. */
export function createBbffRemindersApi(deps?: BbffDataDeps): BbffRemindersApi {
  const client = createBbffDataClient(deps);

  return {
    async list(signal) {
      const since = new Date(Date.now() - REMINDER_RECENT_DAYS * 86_400_000).toISOString();
      const [upcoming, recent] = await Promise.all([
        client.select<unknown>(TABLE, {
          columns: COLUMNS,
          filters: { active: { eq: true } },
          order: { column: "fire_at" },
          limit: REMINDER_LIST_CAP,
          signal,
        }),
        client.select<unknown>(TABLE, {
          columns: COLUMNS,
          filters: { active: { eq: false } },
          or: `last_fired_at.gte.${since},and(last_fired_at.is.null,fire_at.gte.${since})`,
          order: [{ column: "last_fired_at", ascending: false }, { column: "fire_at", ascending: false }],
          limit: REMINDER_LIST_CAP,
          signal,
        }),
      ]);
      const seen = new Set<string>();
      const all = sortReminders(mapRows([...upcoming, ...recent])).filter((r) => !seen.has(r.id) && seen.add(r.id));
      return all.slice(0, REMINDER_LIST_CAP);
    },

    async markDone(id) {
      if (typeof id !== "string" || !id.trim()) throw new BbffDataError("bad_request", undefined, "Invalid reminder id.");
      const [row] = await client.update<unknown>(TABLE, { active: false }, { filters: { id: { eq: id } }, columns: COLUMNS });
      // Row-level security hides other users' rows, so an empty answer means "not yours or gone".
      const reminder = mapReminderRow(row);
      if (!reminder) throw new BbffDataError("not_found");
      return reminder;
    },
  };
}
