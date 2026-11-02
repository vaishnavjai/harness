import { authClearSession, authReadSession, authStoreSession } from "./desktop";
import { readSupabaseConfig } from "./supabase-config";
import {
  refreshSession,
  sessionNeedsRefresh,
  SupabaseAuthError,
  type SupabaseSession,
} from "./supabase-auth";
import type { BbffStreamErrorKind } from "./bbff-stream-client";

export function bbffChatEndpoint(config: { supabaseUrl: string }): string {
  const url = (config?.supabaseUrl ?? "").trim().replace(/\/+$/, "");
  return `${url}/functions/v1/bbff-n8n-chat`;
}

export type BbffUiError = { text: string; needsSignIn: boolean };

export function describeBbffError(kind: BbffStreamErrorKind): BbffUiError {
  switch (kind) {
    case "unauthorized":
      return {
        text: "Your session has ended. Please sign in again.",
        needsSignIn: true,
      };
    case "rate_limited":
      return {
        text: "You are sending messages too quickly. Wait a minute and try again.",
        needsSignIn: false,
      };
    case "too_large":
      return {
        text: "That message is too long.",
        needsSignIn: false,
      };
    case "server":
      return {
        text: "The assistant had a problem. Please try again.",
        needsSignIn: false,
      };
    case "network":
      return {
        text: "Could not reach the service. Check your connection and try again.",
        needsSignIn: false,
      };
    case "persona_not_found":
      return {
        text: "That BBFF no longer exists, so this chat now uses no persona. Try again to resend your message.",
        needsSignIn: false,
      };
    default:
      return {
        text: "The assistant had a problem. Please try again.",
        needsSignIn: false,
      };
  }
}

export type AccessTokenProviderDeps = {
  readSession?: typeof authReadSession;
  storeSession?: typeof authStoreSession;
  clearSession?: typeof authClearSession;
  refresh?: typeof refreshSession;
  now?: () => number;
  config?: { supabaseUrl: string; supabaseAnonKey: string };
};

export type AccessTokenProvider = {
  getToken(): Promise<string | null>;
  getSession(): Promise<SupabaseSession | null>;
  setSession(session: SupabaseSession): Promise<void>;
  signOut(): Promise<void>;
  subscribe(cb: (session: SupabaseSession | null) => void): () => void;
};

export function createAccessTokenProvider(deps?: AccessTokenProviderDeps): AccessTokenProvider {
  const readSession = deps?.readSession ?? authReadSession;
  const storeSession = deps?.storeSession ?? authStoreSession;
  const clearSession = deps?.clearSession ?? authClearSession;
  const refresh = deps?.refresh ?? refreshSession;
  const now = deps?.now ?? (() => Date.now());

  const subscribers = new Set<(session: SupabaseSession | null) => void>();
  let inFlightRefresh: Promise<SupabaseSession | null> | null = null;
  let sessionGeneration = 0;

  function notifySubscribers(session: SupabaseSession | null): void {
    for (const cb of Array.from(subscribers)) {
      try {
        cb(session);
      } catch {
        // A subscriber that throws must not break the others or the caller.
      }
    }
  }

  function getNowSeconds(): number {
    const val = now();
    return val > 1e11 ? Math.floor(val / 1000) : Math.floor(val);
  }

  async function performRefresh(currentSession: SupabaseSession): Promise<SupabaseSession | null> {
    const generation = sessionGeneration;
    const nowSeconds = getNowSeconds();
    try {
      const refreshed = await refresh({
        refreshToken: currentSession.refreshToken,
        ...(deps?.config ? { config: deps.config } : {}),
        now,
      });
      if (generation !== sessionGeneration) {
        return null;
      }
      await storeSession(refreshed);
      notifySubscribers(refreshed);
      return refreshed;
    } catch (err) {
      if (generation !== sessionGeneration) {
        return null;
      }

      const isSessionExpired =
        (err instanceof SupabaseAuthError && err.kind === "session_expired") ||
        (Boolean(err) && typeof err === "object" && (err as { kind?: string }).kind === "session_expired");

      if (isSessionExpired) {
        await clearSession();
        notifySubscribers(null);
        return null;
      }

      const isNetworkOrServerOrRateLimit =
        (err instanceof SupabaseAuthError &&
          (err.kind === "network" || err.kind === "server" || err.kind === "rate_limited")) ||
        (!(err instanceof SupabaseAuthError) && err instanceof Error);

      if (isNetworkOrServerOrRateLimit && nowSeconds < currentSession.expiresAt) {
        return currentSession;
      }

      return null;
    }
  }

  async function getSession(): Promise<SupabaseSession | null> {
    if (inFlightRefresh) {
      return inFlightRefresh;
    }

    const session = await readSession();
    if (!session) {
      return null;
    }

    const nowSeconds = getNowSeconds();
    if (!sessionNeedsRefresh(session, nowSeconds)) {
      return session;
    }

    if (inFlightRefresh) {
      return inFlightRefresh;
    }

    const refreshPromise = performRefresh(session).finally(() => {
      if (inFlightRefresh === refreshPromise) {
        inFlightRefresh = null;
      }
    });
    inFlightRefresh = refreshPromise;
    return refreshPromise;
  }

  async function getToken(): Promise<string | null> {
    const session = await getSession();
    return session ? session.accessToken : null;
  }

  async function setSession(session: SupabaseSession): Promise<void> {
    sessionGeneration++;
    await storeSession(session);
    notifySubscribers(session);
  }

  async function signOut(): Promise<void> {
    sessionGeneration++;
    await clearSession();
    notifySubscribers(null);
  }

  function subscribe(cb: (session: SupabaseSession | null) => void): () => void {
    subscribers.add(cb);
    return () => {
      subscribers.delete(cb);
    };
  }

  return {
    getToken,
    getSession,
    setSession,
    signOut,
    subscribe,
  };
}

let sharedAccessTokenProvider: AccessTokenProvider | null = null;

export function getSharedAccessTokenProvider(): AccessTokenProvider {
  if (!sharedAccessTokenProvider) {
    sharedAccessTokenProvider = createAccessTokenProvider();
  }
  return sharedAccessTokenProvider;
}
