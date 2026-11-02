import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createBbffPersonasApi,
  sessionUserId,
  type BbffPersona,
  type BbffPersonaInput,
  type BbffPersonasApi,
} from "@/app/lib/bbff-personas";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";

export type BbffPersonasStatus = "loading" | "ready" | "error";

export type UseBbffPersonasOptions = {
  tokenProvider?: AccessTokenProvider;
};

export type UseBbffPersonasResult = {
  status: BbffPersonasStatus;
  personas: BbffPersona[];
  error: unknown;
  reload: () => void;
  create: (input: BbffPersonaInput) => Promise<BbffPersona>;
  update: (id: string, input: BbffPersonaInput) => Promise<BbffPersona>;
  remove: (id: string) => Promise<void>;
};

type State = { status: BbffPersonasStatus; personas: BbffPersona[]; error: unknown };

/**
 * The signed-in user's personas. The list starts empty and is cleared whenever the
 * signed-in user changes, and answers that arrive for an earlier user are dropped,
 * so one user's personas are never shown to another.
 */
export function useBbffPersonas(options?: UseBbffPersonasOptions): UseBbffPersonasResult {
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );
  const api: BbffPersonasApi = useMemo(() => createBbffPersonasApi({ tokenProvider }), [tokenProvider]);
  const [state, setState] = useState<State>({ status: "loading", personas: [], error: null });
  const generation = useRef(0);

  const reload = useCallback(() => {
    const current = ++generation.current;
    setState({ status: "loading", personas: [], error: null });
    api.list().then(
      (personas) => {
        if (current === generation.current) setState({ status: "ready", personas, error: null });
      },
      (error: unknown) => {
        if (current === generation.current) setState({ status: "error", personas: [], error });
      },
    );
  }, [api]);

  useEffect(() => {
    let userId: string | null | undefined;
    let active = true;
    reload();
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
      reload();
    });
    return () => {
      active = false;
      generation.current++;
      unsubscribe();
    };
  }, [reload, tokenProvider]);

  /** Applies a change only if no reload (user switch) happened while it ran. */
  const mutate = useCallback(async <T,>(run: () => Promise<T>, apply: (personas: BbffPersona[], value: T) => BbffPersona[]) => {
    const current = generation.current;
    const value = await run();
    if (current === generation.current) {
      setState((prev) => ({ ...prev, personas: apply(prev.personas, value) }));
    }
    return value;
  }, []);

  const create = useCallback(
    (input: BbffPersonaInput) => mutate(() => api.create(input), (list, row) => [...list, row]),
    [api, mutate],
  );
  const update = useCallback(
    (id: string, input: BbffPersonaInput) =>
      mutate(() => api.update(id, input), (list, row) => list.map((p) => (p.id === row.id ? row : p))),
    [api, mutate],
  );
  const remove = useCallback(
    (id: string) => mutate(() => api.remove(id), (list) => list.filter((p) => p.id !== id)),
    [api, mutate],
  );

  return { ...state, reload, create, update, remove };
}
