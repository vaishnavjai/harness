import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createBbffPhoneApi,
  isPhoneLinked,
  type BbffPhoneApi,
  type BbffPhoneState,
} from "@/app/lib/bbff-phone";
import { sessionUserId } from "@/app/lib/bbff-personas";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";

/** While a link code is showing, the row is read this often so the screen flips to "linked" after the call. */
export const PHONE_POLL_MS = 5000;

export type BbffPhoneStatus = "loading" | "ready" | "error";

export type UseBbffPhoneOptions = {
  tokenProvider?: AccessTokenProvider;
  pollMs?: number;
};

export type UseBbffPhoneResult = {
  status: BbffPhoneStatus;
  phone: BbffPhoneState | null;
  error: unknown;
  reload: () => void;
  requestCode: () => Promise<void>;
  unlink: () => Promise<void>;
  setPin: (pin: string) => Promise<void>;
};

type State = { status: BbffPhoneStatus; phone: BbffPhoneState | null; error: unknown };

/**
 * The signed-in user's phone-link state. It is cleared whenever the signed-in user changes (answers
 * for an earlier user are dropped), reloads quietly when the window gets focus or becomes visible, and
 * is read again every `pollMs` while a link code is showing (not while the page is hidden).
 * The PIN is only an argument of `setPin`; it is not kept here.
 */
export function useBbffPhone(options?: UseBbffPhoneOptions): UseBbffPhoneResult {
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );
  const pollMs = options?.pollMs ?? PHONE_POLL_MS;
  const api: BbffPhoneApi = useMemo(() => createBbffPhoneApi({ tokenProvider }), [tokenProvider]);
  const [state, setState] = useState<State>({ status: "loading", phone: null, error: null });
  // Newest-wins for reads; a finished action also bumps it so an older read cannot overwrite the result.
  const generation = useRef(0);
  // Changes with the signed-in user (and on unmount): an action started for an earlier user is dropped.
  const epoch = useRef(0);

  const load = useCallback(
    (quiet: boolean) => {
      const current = ++generation.current;
      if (!quiet) setState({ status: "loading", phone: null, error: null });
      api.getState().then(
        (phone) => {
          if (current === generation.current) setState({ status: "ready", phone, error: null });
        },
        (error: unknown) => {
          if (current !== generation.current) return;
          // A failed quiet refresh keeps what is on screen.
          setState((prev) => (quiet && prev.status === "ready" ? prev : { status: "error", phone: null, error }));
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
      // A token refresh for the same user keeps everything; a different user (or sign-out) starts over.
      if (next === userId) return;
      userId = next;
      epoch.current++;
      load(false);
    });
    const refresh = () => load(true);
    const onVisible = () => {
      if (document.visibilityState !== "hidden") load(true);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      generation.current++;
      epoch.current++;
      unsubscribe();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, tokenProvider]);

  const waiting = state.status === "ready" && state.phone !== null && state.phone.linkCode !== null && !isPhoneLinked(state.phone);
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => {
      if (document.visibilityState !== "hidden") load(true);
    }, pollMs);
    return () => clearInterval(id);
  }, [waiting, load, pollMs]);

  /** Runs a change; if it succeeded and the user is still the same, applies it. Errors propagate. */
  const change = useCallback(
    async <T,>(run: () => Promise<T>, apply: (phone: BbffPhoneState, value: T) => BbffPhoneState) => {
      const started = epoch.current;
      const value = await run();
      if (started !== epoch.current) return;
      generation.current++;
      setState((prev) => (prev.phone ? { status: "ready", phone: apply(prev.phone, value), error: null } : prev));
    },
    [],
  );

  const requestCode = useCallback(
    () => change(() => api.requestLinkCode(), (phone, linkCode) => ({ ...phone, linkCode })),
    [change, api],
  );
  const unlink = useCallback(
    () => change(() => api.unlink(), (phone) => ({ ...phone, phoneLast4: null, phoneVerified: false, linkCode: null })),
    [change, api],
  );
  const setPin = useCallback(
    (pin: string) => change(() => api.setPin(pin), (phone) => ({ ...phone, pinSet: true, pinLocked: false })),
    [change, api],
  );

  return { status: state.status, phone: state.phone, error: state.error, reload, requestCode, unlink, setPin };
}
