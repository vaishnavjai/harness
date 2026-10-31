import { describe, expect, test } from "bun:test";
import {
  bbffChatEndpoint,
  createAccessTokenProvider,
  describeBbffError,
  getSharedAccessTokenProvider,
} from "../src/app/lib/bbff-session";
import { SupabaseAuthError, type SupabaseSession } from "../src/app/lib/supabase-auth";

const TEST_CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "fake-key",
};

describe("bbffChatEndpoint", () => {
  test("generates expected endpoint without double slash", () => {
    expect(bbffChatEndpoint({ supabaseUrl: "https://example.supabase.co" })).toBe(
      "https://example.supabase.co/functions/v1/bbff-n8n-chat",
    );
  });

  test("strips trailing slashes from supabaseUrl", () => {
    expect(bbffChatEndpoint({ supabaseUrl: "https://example.supabase.co/" })).toBe(
      "https://example.supabase.co/functions/v1/bbff-n8n-chat",
    );
    expect(bbffChatEndpoint({ supabaseUrl: "https://example.supabase.co///" })).toBe(
      "https://example.supabase.co/functions/v1/bbff-n8n-chat",
    );
  });

  test("trims whitespace from supabaseUrl", () => {
    expect(bbffChatEndpoint({ supabaseUrl: "  https://example.supabase.co/  " })).toBe(
      "https://example.supabase.co/functions/v1/bbff-n8n-chat",
    );
  });
});

describe("describeBbffError", () => {
  test("unauthorized error returns correct text and needsSignIn true", () => {
    const error = describeBbffError("unauthorized");
    expect(error).toEqual({
      text: "Your session has ended. Please sign in again.",
      needsSignIn: true,
    });
  });

  test("rate_limited error returns correct text and needsSignIn false", () => {
    const error = describeBbffError("rate_limited");
    expect(error).toEqual({
      text: "You are sending messages too quickly. Wait a minute and try again.",
      needsSignIn: false,
    });
  });

  test("too_large error returns correct text and needsSignIn false", () => {
    const error = describeBbffError("too_large");
    expect(error).toEqual({
      text: "That message is too long.",
      needsSignIn: false,
    });
  });

  test("server error returns correct text and needsSignIn false", () => {
    const error = describeBbffError("server");
    expect(error).toEqual({
      text: "The assistant had a problem. Please try again.",
      needsSignIn: false,
    });
  });

  test("network error returns correct text and needsSignIn false", () => {
    const error = describeBbffError("network");
    expect(error).toEqual({
      text: "Could not reach the service. Check your connection and try again.",
      needsSignIn: false,
    });
  });
});

describe("createAccessTokenProvider", () => {
  const baseNowSec = 1700000000;
  const baseNowMs = baseNowSec * 1000;

  function makeSampleSession(expiresAt: number, suffix = "1"): SupabaseSession {
    return {
      accessToken: `access-token-${suffix}`,
      refreshToken: `refresh-token-${suffix}`,
      expiresAt,
      user: {
        id: `user-${suffix}`,
        email: `user${suffix}@example.test`,
      },
    };
  }

  test("no session -> returns null with zero refresh calls", async () => {
    let refreshCalls = 0;
    const provider = createAccessTokenProvider({
      readSession: async () => null,
      storeSession: async () => {},
      clearSession: async () => {},
      refresh: async () => {
        refreshCalls++;
        return makeSampleSession(baseNowSec + 3600);
      },
      now: () => baseNowMs,
      config: TEST_CONFIG,
    });

    const token = await provider.getToken();
    expect(token).toBeNull();
    expect(refreshCalls).toBe(0);

    const session = await provider.getSession();
    expect(session).toBeNull();
  });

  test("fresh session -> returns token with zero refresh calls", async () => {
    let refreshCalls = 0;
    const stored = makeSampleSession(baseNowSec + 3600, "fresh");
    const provider = createAccessTokenProvider({
      readSession: async () => stored,
      storeSession: async () => {},
      clearSession: async () => {},
      refresh: async () => {
        refreshCalls++;
        return makeSampleSession(baseNowSec + 7200, "refreshed");
      },
      now: () => baseNowMs,
      config: TEST_CONFIG,
    });

    const token = await provider.getToken();
    expect(token).toBe("access-token-fresh");
    expect(refreshCalls).toBe(0);

    const session = await provider.getSession();
    expect(session).toEqual(stored);
    expect(refreshCalls).toBe(0);
  });

  test("near expiry -> one refresh, stored", async () => {
    let refreshCalls = 0;
    let storedSession: SupabaseSession | null = makeSampleSession(baseNowSec + 60, "expiring");
    const refreshedSession = makeSampleSession(baseNowSec + 3600, "refreshed");

    const provider = createAccessTokenProvider({
      readSession: async () => storedSession,
      storeSession: async (s) => {
        storedSession = s;
      },
      clearSession: async () => {
        storedSession = null;
      },
      refresh: async () => {
        refreshCalls++;
        return refreshedSession;
      },
      now: () => baseNowMs,
      config: TEST_CONFIG,
    });

    const token = await provider.getToken();
    expect(token).toBe("access-token-refreshed");
    expect(refreshCalls).toBe(1);
    expect(storedSession).toEqual(refreshedSession);
  });

  test("two concurrent calls -> one refresh", async () => {
    let refreshCalls = 0;
    let storedSession: SupabaseSession | null = makeSampleSession(baseNowSec + 60, "expiring");
    const refreshedSession = makeSampleSession(baseNowSec + 3600, "refreshed");

    const provider = createAccessTokenProvider({
      readSession: async () => {
        await new Promise((r) => setTimeout(r, 10));
        return storedSession;
      },
      storeSession: async (s) => {
        storedSession = s;
      },
      clearSession: async () => {
        storedSession = null;
      },
      refresh: async () => {
        refreshCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return refreshedSession;
      },
      now: () => baseNowMs,
      config: TEST_CONFIG,
    });

    const [t1, t2] = await Promise.all([provider.getToken(), provider.getToken()]);
    expect(t1).toBe("access-token-refreshed");
    expect(t2).toBe("access-token-refreshed");
    expect(refreshCalls).toBe(1);
  });

  test("refresh session_expired -> cleared and null", async () => {
    let clearCalls = 0;
    let storedSession: SupabaseSession | null = makeSampleSession(baseNowSec + 60, "expired");
    let subscriberPayload: SupabaseSession | null = "initial" as unknown as null;

    const provider = createAccessTokenProvider({
      readSession: async () => storedSession,
      storeSession: async (s) => {
        storedSession = s;
      },
      clearSession: async () => {
        clearCalls++;
        storedSession = null;
      },
      refresh: async () => {
        throw new SupabaseAuthError("session_expired", 401);
      },
      now: () => baseNowMs,
      config: TEST_CONFIG,
    });

    provider.subscribe((s) => {
      subscriberPayload = s;
    });

    const token = await provider.getToken();
    expect(token).toBeNull();
    expect(clearCalls).toBe(1);
    expect(storedSession).toBeNull();
    expect(subscriberPayload).toBeNull();
  });

  test("refresh network with a still-valid old token -> returns old token", async () => {
    let clearCalls = 0;
    // Expiring in 60s (needs refresh because default skew is 120s, but still valid since baseNowSec < expiresAt)
    const storedSession = makeSampleSession(baseNowSec + 60, "still-valid");

    const provider = createAccessTokenProvider({
      readSession: async () => storedSession,
      storeSession: async () => {},
      clearSession: async () => {
        clearCalls++;
      },
      refresh: async () => {
        throw new SupabaseAuthError("network");
      },
      now: () => baseNowMs,
      config: TEST_CONFIG,
    });

    const token = await provider.getToken();
    expect(token).toBe("access-token-still-valid");
    expect(clearCalls).toBe(0);

    const session = await provider.getSession();
    expect(session).toEqual(storedSession);
  });

  test("refresh network with an expired old token -> returns null", async () => {
    let clearCalls = 0;
    // Already expired in the past
    const storedSession = makeSampleSession(baseNowSec - 10, "already-expired");

    const provider = createAccessTokenProvider({
      readSession: async () => storedSession,
      storeSession: async () => {},
      clearSession: async () => {
        clearCalls++;
      },
      refresh: async () => {
        throw new SupabaseAuthError("network");
      },
      now: () => baseNowMs,
      config: TEST_CONFIG,
    });

    const token = await provider.getToken();
    expect(token).toBeNull();
    expect(clearCalls).toBe(0);

    const session = await provider.getSession();
    expect(session).toBeNull();
  });

  test("setSession stores session and notifies subscribers", async () => {
    let storedSession: SupabaseSession | null = null;
    const received: (SupabaseSession | null)[] = [];

    const provider = createAccessTokenProvider({
      readSession: async () => storedSession,
      storeSession: async (s) => {
        storedSession = s;
      },
      clearSession: async () => {
        storedSession = null;
      },
      refresh: async () => makeSampleSession(baseNowSec + 3600),
      now: () => baseNowMs,
    });

    provider.subscribe((s) => received.push(s));

    const sample = makeSampleSession(baseNowSec + 3600, "set");
    await provider.setSession(sample);

    expect(storedSession).toEqual(sample);
    expect(received).toEqual([sample]);
  });

  test("signOut clears session and notifies subscribers with null", async () => {
    let storedSession: SupabaseSession | null = makeSampleSession(baseNowSec + 3600);
    const received: (SupabaseSession | null)[] = [];

    const provider = createAccessTokenProvider({
      readSession: async () => storedSession,
      storeSession: async (s) => {
        storedSession = s;
      },
      clearSession: async () => {
        storedSession = null;
      },
      refresh: async () => makeSampleSession(baseNowSec + 3600),
      now: () => baseNowMs,
    });

    provider.subscribe((s) => received.push(s));
    await provider.signOut();

    expect(storedSession).toBeNull();
    expect(received).toEqual([null]);
  });

  test("unsubscribe stops notifying callback", async () => {
    const received: (SupabaseSession | null)[] = [];
    const provider = createAccessTokenProvider({
      readSession: async () => null,
      storeSession: async () => {},
      clearSession: async () => {},
      refresh: async () => makeSampleSession(baseNowSec + 3600),
      now: () => baseNowMs,
    });

    const unsubscribe = provider.subscribe((s) => received.push(s));
    await provider.signOut();
    expect(received).toHaveLength(1);

    unsubscribe();
    await provider.signOut();
    expect(received).toHaveLength(1);
  });

  test("throwing subscriber does not break other subscribers or caller", async () => {
    const received: (SupabaseSession | null)[] = [];
    const provider = createAccessTokenProvider({
      readSession: async () => null,
      storeSession: async () => {},
      clearSession: async () => {},
      refresh: async () => makeSampleSession(baseNowSec + 3600),
      now: () => baseNowMs,
    });

    provider.subscribe(() => {
      throw new Error("subscriber exploded");
    });
    provider.subscribe((s) => received.push(s));

    const sample = makeSampleSession(baseNowSec + 3600, "safe");
    await expect(provider.setSession(sample)).resolves.toBeUndefined();
    expect(received).toEqual([sample]);
  });

  test("getSharedAccessTokenProvider returns a singleton", () => {
    const p1 = getSharedAccessTokenProvider();
    const p2 = getSharedAccessTokenProvider();
    expect(p1).toBe(p2);
    expect(typeof p1.getToken).toBe("function");
    expect(typeof p1.getSession).toBe("function");
  });
});
