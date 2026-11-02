import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sessionUserId } from "@/app/lib/bbff-personas";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";
import {
  createBbffRemindersApi,
  reminderErrorKey,
  sortReminders,
  type BbffReminder,
  type BbffRemindersApi,
} from "@/app/lib/reminders";
import { markReminderDone, REMINDERS_CHANGED_EVENT } from "./reminder-live";

export type BbffRemindersStatus = "loading" | "ready" | "error";

export type UseBbffRemindersOptions = {
  tokenProvider?: AccessTokenProvider;
};

export type UseBbffRemindersResult = {
  status: BbffRemindersStatus;
  reminders: BbffReminder[];
  error: unknown;
  /** i18n key of the last failed "Mark done", or null. */
  actionErrorKey: string | null;
  /** Ids whose "Mark done" is in flight. */
  pending: ReadonlySet<string>;
  reload: () => void;
  markDone: (id: string) => Promise<void>;
};

type State = { status: BbffRemindersStatus; reminders: BbffReminder[]; error: unknown; actionErrorKey: string | null };

/**
 * The signed-in user's reminders. The list is cleared whenever the signed-in user changes and
 * answers that arrive for an earlier user are dropped. It reloads quietly when the window gets
 * focus and when the live listener reports a fire or a "Mark done".
 */
export function useBbffReminders(options?: UseBbffRemindersOptions): UseBbffRemindersResult {
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );
  const api: BbffRemindersApi = useMemo(() => createBbffRemindersApi({ tokenProvider }), [tokenProvider]);
  const [state, setState] = useState<State>({ status: "loading", reminders: [], error: null, actionErrorKey: null });
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const generation = useRef(0);
  // Bumped when the user changes or the page goes away, so late answers for another user are dropped.
  const userEpoch = useRef(0);
  const pendingRef = useRef<ReadonlySet<string>>(pending);
  pendingRef.current = pending;

  const load = useCallback(
    (quiet: boolean) => {
      const current = ++generation.current;
      if (!quiet) setState({ status: "loading", reminders: [], error: null, actionErrorKey: null });
      api.list().then(
        (rows) => {
          if (current !== generation.current) return;
          // A "Mark done" still in flight stays done on screen even if this answer predates it.
          const reminders = sortReminders(rows.map((r) => (pendingRef.current.has(r.id) ? { ...r, active: false } : r)));
          setState((prev) => ({ ...prev, status: "ready", reminders, error: null }));
        },
        (error: unknown) => {
          if (current !== generation.current) return;
          // A failed quiet refresh keeps what is on screen.
          setState((prev) => (quiet && prev.status === "ready" ? prev : { ...prev, status: "error", reminders: [], error }));
        },
      );
    },
    [api],
  );
  const reload = useCallback(() => load(false), [load]);

  useEffect(() => {
    let userId: string | null | undefined;
    let active = true;
    load(false);
    tokenProvider.getSession().then(
      (session) => {
        if (active && userId === undefined) userId = sessionUserId(session);
      },
      () => undefined,
    );
    const unsubscribe = tokenProvider.subscribe((session) => {
      const next = sessionUserId(session);
      // A token refresh for the same user keeps the list; a different user (or sign-out) reloads it.
      if (next === userId) return;
      userId = next;
      userEpoch.current++;
      setPending(new Set());
      load(false);
    });
    const refresh = () => load(true);
    window.addEventListener("focus", refresh);
    window.addEventListener(REMINDERS_CHANGED_EVENT, refresh);
    return () => {
      active = false;
      generation.current++;
      userEpoch.current++;
      unsubscribe();
      window.removeEventListener("focus", refresh);
      window.removeEventListener(REMINDERS_CHANGED_EVENT, refresh);
    };
  }, [load, tokenProvider]);

  const markDone = useCallback(
    async (id: string) => {
      const before = state.reminders.find((r) => r.id === id);
      if (!before || !before.active) return;
      const epoch = userEpoch.current;
      setPending((prev) => new Set(prev).add(id));
      setState((prev) => ({
        ...prev,
        actionErrorKey: null,
        reminders: sortReminders(prev.reminders.map((r) => (r.id === id ? { ...r, active: false } : r))),
      }));
      let failure: unknown = null;
      try {
        await markReminderDone(id, api);
      } catch (error) {
        failure = error;
      }
      if (epoch !== userEpoch.current) return;
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      if (failure !== null) {
        setState((prev) => ({
          ...prev,
          actionErrorKey: reminderErrorKey(failure),
          reminders: sortReminders(prev.reminders.map((r) => (r.id === id ? before : r))),
        }));
      }
    },
    [api, state.reminders],
  );

  return { ...state, pending, reload, markDone };
}
