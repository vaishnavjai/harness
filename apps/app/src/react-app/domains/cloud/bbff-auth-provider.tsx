/** @jsxImportSource react */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  getSharedAccessTokenProvider,
  type AccessTokenProvider,
} from "../../../app/lib/bbff-session";
import {
  signInWithPassword,
  SupabaseAuthError,
  type SupabaseAuthErrorKind,
} from "../../../app/lib/supabase-auth";
import {
  createBbffSignInError,
  initialBbffAuthState,
  resolveBbffAuthState,
  validateSignInCredentials,
  type BbffAuthStatus,
  type BbffAuthState,
  type BbffSignInError,
  type BbffUser,
} from "./bbff-auth-state";

export type BbffAuthContextValue = {
  status: BbffAuthStatus;
  user: BbffUser | null;
  signIn(email: string, password: string): Promise<{ ok: true } | { ok: false; error: BbffSignInError }>;
  signOut(): Promise<void>;
};

export const BbffAuthContext = createContext<BbffAuthContextValue | null>(null);

export function useOptionalBbffAuth(): BbffAuthContextValue | null {
  return useContext(BbffAuthContext);
}

export function useBbffAuth(): BbffAuthContextValue {
  const context = useContext(BbffAuthContext);
  if (!context) {
    throw new Error("useBbffAuth must be used within a BbffAuthProvider");
  }
  return context;
}

export type BbffAuthProviderProps = {
  children: ReactNode;
  tokenProvider?: AccessTokenProvider;
  signInImpl?: typeof signInWithPassword;
};

export function BbffAuthProvider({
  children,
  tokenProvider,
  signInImpl = signInWithPassword,
}: BbffAuthProviderProps) {
  const provider = useMemo(() => tokenProvider ?? getSharedAccessTokenProvider(), [tokenProvider]);
  const [state, setState] = useState<BbffAuthState>(initialBbffAuthState);

  useEffect(() => {
    let active = true;

    const unsubscribe = provider.subscribe((session) => {
      if (!active) return;
      setState(resolveBbffAuthState(session));
    });

    provider
      .getSession()
      .then((session) => {
        if (!active) return;
        setState(resolveBbffAuthState(session));
      })
      .catch(() => {
        if (!active) return;
        setState({ status: "signed_out", user: null });
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [provider]);

  useEffect(() => {
    if (state.status !== "signed_in") return;

    const checkRefresh = () => {
      void provider.getSession().catch(() => {});
    };

    const intervalId = setInterval(checkRefresh, 60000);

    const onFocus = () => {
      checkRefresh();
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        checkRefresh();
      }
    };

    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      clearInterval(intervalId);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [provider, state.status]);

  const signIn = useCallback(
    async (
      email: string,
      password: string,
    ): Promise<{ ok: true } | { ok: false; error: BbffSignInError }> => {
      const validation = validateSignInCredentials(email, password);
      if (!validation.valid) {
        return {
          ok: false,
          error: createBbffSignInError("invalid_credentials"),
        };
      }

      try {
        const session = await signInImpl({
          email: validation.trimmedEmail,
          password,
        });
        await provider.setSession(session);
        return { ok: true };
      } catch (err) {
        let kind: SupabaseAuthErrorKind = "server";
        if (err instanceof SupabaseAuthError) {
          kind = err.kind;
        } else if (
          err &&
          typeof err === "object" &&
          "kind" in err &&
          typeof (err as { kind: unknown }).kind === "string"
        ) {
          kind = (err as { kind: SupabaseAuthErrorKind }).kind;
        }
        return {
          ok: false,
          error: createBbffSignInError(kind),
        };
      }
    },
    [provider, signInImpl],
  );

  const signOut = useCallback(async (): Promise<void> => {
    await provider.signOut();
  }, [provider]);

  const value = useMemo<BbffAuthContextValue>(
    () => ({
      status: state.status,
      user: state.user,
      signIn,
      signOut,
    }),
    [state.status, state.user, signIn, signOut],
  );

  return <BbffAuthContext.Provider value={value}>{children}</BbffAuthContext.Provider>;
}
