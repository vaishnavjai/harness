import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createBbffLocationApi,
  type BbffLocationApi,
  type BbffLocationConsent,
} from "@/app/lib/bbff-location";
import { sessionUserId } from "@/app/lib/bbff-personas";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";

export type BbffLocationStatus = "loading" | "ready" | "error";

export type UseBbffLocationOptions = {
  tokenProvider?: AccessTokenProvider;
};

export type UseBbffLocationResult = {
  status: BbffLocationStatus;
  /** The stored consent; null while loading, after an error, or when the user has no row yet (= off). */
  consent: BbffLocationConsent | null;
  error: unknown;
  reload: () => void;
  grant: (region: string) => Promise<void>;
  revoke: () => Promise<void>;
  dropPrecise: () => Promise<void>;
};

type State = { status: BbffLocationStatus; consent: BbffLocationConsent | null; error: unknown };

/**
 * The signed-in user's location consent. The state is cleared whenever the signed-in user changes
 * (answers for an earlier user are dropped), and it reloads quietly when the window gets focus.
 * The region is personal data: it is only held in state, never logged.
 */
export function useBbffLocation(options?: UseBbffLocationOptions): UseBbffLocationResult {
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );
  const api: BbffLocationApi = useMemo(() => createBbffLocationApi({ tokenProvider }), [tokenProvider]);
  const [state, setState] = useState<State>({ status: "loading", consent: null, error: null });
  // Bumped by every load and every finished change, so an older answer never overwrites a newer one.
  const sequence = useRef(0);
  // Bumped when the user changes or the page goes away: a change that finishes later is dropped.
  const userEpoch = useRef(0);

  const load = useCallback(
    (quiet: boolean) => {
      const current = ++sequence.current;
      if (!quiet) setState({ status: "loading", consent: null, error: null });
      api.get().then(
        (consent) => {
          if (current === sequence.current) setState({ status: "ready", consent, error: null });
        },
        (error: unknown) => {
          if (current !== sequence.current) return;
          // A failed quiet refresh keeps what is on screen.
          setState((prev) => (quiet && prev.status === "ready" ? prev : { status: "error", consent: null, error }));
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
      // A token refresh for the same user keeps the state; a different user (or sign-out) starts over.
      if (next === userId) return;
      userId = next;
      userEpoch.current++;
      load(false);
    });
    const refresh = () => load(true);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      sequence.current++;
      userEpoch.current++;
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [load, tokenProvider]);

  /** Runs a change; its answer replaces the state unless the user changed meanwhile. */
  const change = useCallback(async (run: () => Promise<BbffLocationConsent>) => {
    const epoch = userEpoch.current;
    const consent = await run();
    if (epoch === userEpoch.current) {
      sequence.current++;
      setState({ status: "ready", consent, error: null });
    }
  }, []);

  const grant = useCallback((region: string) => change(() => api.grant(region)), [api, change]);
  const revoke = useCallback(() => change(() => api.revoke()), [api, change]);
  const dropPrecise = useCallback(() => change(() => api.dropPrecise()), [api, change]);

  return { ...state, reload, grant, revoke, dropPrecise };
}
