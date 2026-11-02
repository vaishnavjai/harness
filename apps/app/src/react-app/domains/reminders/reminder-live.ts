// Live fire detection for the signed-in user's reminders.
//
// Two sources feed ONE detector (`detectFires`): Supabase Realtime row changes, and a poll
// every 45 s plus one on window focus. The poll is the fallback for a table that is not in the
// Realtime publication; either source alone is enough. Start-up takes a silent baseline.
// Reminders that fired while the app was closed give ONE summary toast, never one per reminder.
//
// NOT verified against the live service: the Realtime payload for this table (see bbff-realtime.ts).
// Reminder text is shown to the user only; it is never logged.

import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import { sessionUserId } from "@/app/lib/bbff-personas";
import { subscribeToTable } from "@/app/lib/bbff-realtime";
import { getSharedAccessTokenProvider } from "@/app/lib/bbff-session";
import {
  buildSnapshot,
  createBbffRemindersApi,
  detectFires,
  firedSince,
  mapReminderRow,
  reminderErrorKey,
  type BbffReminder,
  type BbffRemindersApi,
} from "@/app/lib/reminders";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";

export const REMINDER_POLL_MS = 45_000;
/** Window event: a reminder fired or was marked done, so open lists should reload. */
export const REMINDERS_CHANGED_EVENT = "bbff-reminders-changed";

const TOAST_MS = 60_000;
const MAX_QUEUED_CHANGES = 100;
const SAFE_USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function emitRemindersChanged(): void {
  try {
    window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT));
  } catch {
    // no window
  }
}

function lastSeenKey(userId: string): string {
  return `bbff.reminders.last-seen:${userId}`;
}

function readLastSeen(userId: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(lastSeenKey(userId)));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeLastSeen(userId: string, at: number): void {
  try {
    window.localStorage.setItem(lastSeenKey(userId), String(Math.floor(at)));
  } catch {
    // storage unavailable: the next start-up just gives no away summary
  }
}

type Run = {
  stop(): void;
  /** Tells the detector this device is about to mark `id` done; returns the undo for a failed call. */
  beginDone(id: string): () => void;
};

let activeRun: Run | null = null;

/**
 * Marks a reminder done (`active=false`). The running detector is told first, so the
 * change coming back over Realtime or the next poll is not mistaken for a fire.
 */
export async function markReminderDone(id: string, api: BbffRemindersApi = sharedApi()): Promise<void> {
  const undo = activeRun?.beginDone(id) ?? (() => {});
  try {
    await api.markDone(id);
  } catch (error) {
    undo();
    throw error;
  }
  emitRemindersChanged();
}

let sharedRemindersApi: BbffRemindersApi | null = null;
function sharedApi(): BbffRemindersApi {
  if (!sharedRemindersApi) sharedRemindersApi = createBbffRemindersApi();
  return sharedRemindersApi;
}

type RunOptions = { openReminders?: () => void };

function startRun(userId: string, options: RunOptions): Run {
  const api = sharedApi();
  const controller = new AbortController();
  const toastIds = new Set<string>();
  let alive = true;
  let snapshot: Map<string, BbffReminder> | null = null;
  let queued: BbffReminder[] = [];
  let touched = new Set<string>();
  let polling = false;
  let sawLost = false;
  let permissionAsked = false;

  function osNotify(reminder: BbffReminder) {
    const Api = (globalThis as { Notification?: typeof Notification }).Notification;
    if (typeof Api !== "function" || Api.permission === "denied") return;
    const show = () => {
      try {
        const title = reminder.reminderType.charAt(0).toUpperCase() + reminder.reminderType.slice(1);
        const note = new Api(title, {
          ...(reminder.message ? { body: reminder.message } : {}),
          tag: `bbff-reminder-${reminder.id}`,
        });
        note.onclick = () => {
          try {
            window.focus();
            note.close();
          } catch {
            // already closed
          }
        };
      } catch {
        // the OS refused the notification; the toast is still shown
      }
    };
    if (Api.permission === "granted") {
      show();
      return;
    }
    if (permissionAsked) return;
    permissionAsked = true;
    try {
      Promise.resolve(Api.requestPermission()).then(
        (permission) => {
          if (alive && permission === "granted") show();
        },
        () => {},
      );
    } catch {
      // permission API unavailable
    }
  }

  function showToast(reminder: BbffReminder) {
    const id = `bbff-reminder-${reminder.id}`;
    toastIds.add(id);
    toast.info(reminder.message ?? t("bbff_feature.reminders.fallback_message"), {
      id,
      description: reminder.reminderType,
      duration: TOAST_MS,
      action: {
        label: t("bbff_feature.reminders.mark_done"),
        onClick: () => {
          markReminderDone(reminder.id, api).catch((error: unknown) => {
            toast.error(t("bbff_feature.reminders.mark_done_failed", { reason: t(reminderErrorKey(error)) }));
          });
        },
      },
      cancel: { label: t("bbff_feature.reminders.dismiss"), onClick: () => {} },
    });
  }

  function process(rows: readonly BbffReminder[], now: number) {
    if (!snapshot) return;
    const result = detectFires(snapshot, rows, now);
    snapshot = result.snapshot;
    for (const reminder of result.fired) {
      showToast(reminder);
      osNotify(reminder);
    }
    if (result.fired.length > 0) emitRemindersChanged();
  }

  function awaySummary(rows: readonly BbffReminder[], now: number) {
    const since = readLastSeen(userId);
    if (since === null) return;
    const count = firedSince(rows, since, now).length;
    if (count === 0) return;
    const id = "bbff-reminders-away";
    toastIds.add(id);
    toast.info(t("bbff_feature.reminders.away_summary", { count }), {
      id,
      duration: TOAST_MS,
      action: { label: t("bbff_feature.reminders.open_list"), onClick: () => options.openReminders?.() },
    });
  }

  async function poll() {
    if (!alive || polling) return;
    polling = true;
    touched = new Set();
    const startedAt = Date.now();
    try {
      const rows = await api.list(controller.signal);
      if (!alive) return;
      const now = Date.now();
      if (snapshot === null) {
        snapshot = buildSnapshot(rows);
        awaySummary(rows, now);
        const early = queued;
        queued = [];
        process(early, now);
      } else {
        // Rows a Realtime change already updated while this request was out are newer than it.
        process(rows.filter((row) => !touched.has(row.id)), now);
      }
      writeLastSeen(userId, startedAt);
    } catch {
      // offline or signed out: the next tick tries again
    } finally {
      polling = false;
    }
  }

  function onChange(change: { new: Record<string, unknown> }) {
    const row = mapReminderRow(change.new);
    if (!row || !alive) return;
    const owner = change.new.user_id;
    if (typeof owner === "string" && owner !== userId) return;
    if (!snapshot) {
      if (queued.length < MAX_QUEUED_CHANGES) queued.push(row);
      return;
    }
    touched.add(row.id);
    process([row], Date.now());
    writeLastSeen(userId, Date.now());
  }

  const timer = setInterval(() => void poll(), REMINDER_POLL_MS);
  const onFocus = () => void poll();
  window.addEventListener("focus", onFocus);
  const unsubscribe = SAFE_USER_ID.test(userId)
    ? subscribeToTable(
        {
          table: "reminders",
          filter: `user_id=eq.${userId}`,
          onStatus: (status) => {
            if (status === "lost") sawLost = true;
            // Changes made while the socket was down are not replayed, so look again.
            if (status === "live" && sawLost) {
              sawLost = false;
              void poll();
            }
          },
        },
        onChange,
      )
    : () => {};
  void poll();

  return {
    stop() {
      if (!alive) return;
      alive = false;
      if (snapshot) writeLastSeen(userId, Date.now());
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      unsubscribe();
      for (const id of toastIds) toast.dismiss(id);
      snapshot = null;
      queued = [];
      touched = new Set();
    },

    beginDone(id) {
      const before = snapshot?.get(id);
      if (!snapshot || !before) return () => {};
      touched.add(id);
      const after = { ...before, active: false };
      snapshot = new Map(snapshot).set(id, after);
      return () => {
        if (snapshot?.get(id) === after) snapshot = new Map(snapshot).set(id, before);
      };
    },
  };
}

/**
 * Starts watching the signed-in user's reminders. Follows sign-in, sign-out and a change of user:
 * the old run is torn down (subscription, timers, snapshot) before a new one starts.
 * Does nothing outside BBFF builds. Returns the stop function.
 */
export function startReminderLive(options: RunOptions = {}): () => void {
  if (!isBbffManagedBuild()) return () => {};
  const provider = getSharedAccessTokenProvider();
  let stopped = false;
  let userId: string | null | undefined;
  let run: Run | null = null;

  const follow = (next: string | null) => {
    if (stopped || next === userId) return;
    userId = next;
    run?.stop();
    run = next ? startRun(next, options) : null;
    activeRun = run;
  };

  // A token refresh for the same user changes nothing; a different user (or sign-out) restarts.
  const unsubscribe = provider.subscribe((session) => follow(sessionUserId(session)));
  provider.getSession().then(
    (session) => {
      if (userId === undefined) follow(sessionUserId(session));
    },
    () => {
      if (userId === undefined) follow(null);
    },
  );

  return () => {
    stopped = true;
    unsubscribe();
    run?.stop();
    if (activeRun === run) activeRun = null;
    run = null;
  };
}
