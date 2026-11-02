import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createBbffCallsApi, type BbffCall, type BbffCallsApi } from "@/app/lib/bbff-calls";
import { sessionUserId } from "@/app/lib/bbff-personas";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";

export type BbffCallsStatus = "loading" | "ready" | "error";

/** The one recording that is loading, loaded or failed. `url` is a `blob:` URL while `ready`. */
export type BbffCallPlayback = {
  callId: string;
  status: "loading" | "ready" | "error";
  url: string | null;
  error: unknown;
};

export type UseBbffCallsOptions = {
  tokenProvider?: AccessTokenProvider;
};

export type UseBbffCallsResult = {
  status: BbffCallsStatus;
  calls: BbffCall[];
  error: unknown;
  playback: BbffCallPlayback | null;
  reload: () => void;
  /** Downloads the recording (nothing is fetched before this) and loads it; replaces any other loaded recording. */
  play: (call: BbffCall) => void;
};

type State = { status: BbffCallsStatus; calls: BbffCall[]; error: unknown };

/**
 * The signed-in user's calls, newest first. The list and the loaded recording are cleared whenever
 * the signed-in user changes (answers for an earlier user are dropped), and the list reloads quietly
 * when the window gets focus. At most one recording is loaded at a time: its object URL is revoked
 * when another one is played, and on unmount.
 */
export function useBbffCalls(options?: UseBbffCallsOptions): UseBbffCallsResult {
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );
  const api: BbffCallsApi = useMemo(() => createBbffCallsApi({ tokenProvider }), [tokenProvider]);
  const [state, setState] = useState<State>({ status: "loading", calls: [], error: null });
  const [playback, setPlayback] = useState<BbffCallPlayback | null>(null);
  const generation = useRef(0);
  // Bumped whenever the loaded recording is released, so a late download is dropped.
  const playToken = useRef(0);
  const objectUrl = useRef<string | null>(null);
  const downloading = useRef<AbortController | null>(null);

  const release = useCallback(() => {
    playToken.current++;
    downloading.current?.abort();
    downloading.current = null;
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
  }, []);

  const load = useCallback(
    (quiet: boolean) => {
      const current = ++generation.current;
      if (!quiet) setState({ status: "loading", calls: [], error: null });
      api.list().then(
        (calls) => {
          if (current === generation.current) setState({ status: "ready", calls, error: null });
        },
        (error: unknown) => {
          if (current !== generation.current) return;
          // A failed quiet refresh keeps what is on screen.
          setState((prev) => (quiet && prev.status === "ready" ? prev : { status: "error", calls: [], error }));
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
      release();
      setPlayback(null);
      load(false);
    });
    const refresh = () => load(true);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      generation.current++;
      release();
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [load, release, tokenProvider]);

  const play = useCallback(
    (call: BbffCall) => {
      if (!call.hasAudio) return;
      release();
      const token = playToken.current;
      const controller = new AbortController();
      downloading.current = controller;
      setPlayback({ callId: call.id, status: "loading", url: null, error: null });
      api.fetchAudio(call, controller.signal).then(
        (blob) => {
          if (token !== playToken.current) return;
          downloading.current = null;
          try {
            objectUrl.current = URL.createObjectURL(blob);
          } catch (error) {
            setPlayback({ callId: call.id, status: "error", url: null, error });
            return;
          }
          setPlayback({ callId: call.id, status: "ready", url: objectUrl.current, error: null });
        },
        (error: unknown) => {
          if (token !== playToken.current) return;
          downloading.current = null;
          setPlayback({ callId: call.id, status: "error", url: null, error });
        },
      );
    },
    [api, release],
  );

  return { ...state, playback, reload, play };
}
