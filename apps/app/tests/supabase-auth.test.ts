import { describe, expect, test } from "bun:test";
import {
  refreshSession,
  sessionNeedsRefresh,
  signInWithPassword,
  SupabaseAuthError,
} from "../src/app/lib/supabase-auth";

const TEST_CONFIG = {
  supabaseUrl: "https://example.test",
  supabaseAnonKey: "fake-anon-key-12345",
};

describe("signInWithPassword", () => {
  const email = "user@example.test";
  const password = "super-secret-password-123";

  test("sends exact URL, method, headers, and body", async () => {
    let calledUrl = "";
    let calledInit: RequestInit | undefined;

    const fakeFetch: typeof fetch = async (url, init) => {
      calledUrl = String(url);
      calledInit = init;
      return new Response(
        JSON.stringify({
          access_token: "fake-access-token",
          refresh_token: "fake-refresh-token",
          expires_at: 1900000000,
          user: {
            id: "user-id-1",
            email: "user@example.test",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const session = await signInWithPassword({
      config: TEST_CONFIG,
      fetchImpl: fakeFetch,
      email,
      password,
    });

    expect(calledUrl).toBe("https://example.test/auth/v1/token?grant_type=password");
    expect(calledInit?.method).toBe("POST");
    expect(calledInit?.headers).toEqual({
      "apikey": TEST_CONFIG.supabaseAnonKey,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(calledInit?.body))).toEqual({
      email,
      password,
    });

    expect(session).toEqual({
      accessToken: "fake-access-token",
      refreshToken: "fake-refresh-token",
      expiresAt: 1900000000,
      user: {
        id: "user-id-1",
        email: "user@example.test",
      },
    });
  });

  test("success mapping with only expires_in (calculates expiresAt via now)", async () => {
    const fixedNowMs = 1700000000 * 1000;
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          access_token: "token-a",
          refresh_token: "token-b",
          expires_in: 3600,
          user: { id: "uid", email: "u@example.test" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const session = await signInWithPassword({
      config: TEST_CONFIG,
      fetchImpl: fakeFetch,
      now: () => fixedNowMs,
      email,
      password,
    });

    expect(session.expiresAt).toBe(1700000000 + 3600);
  });

  test("success mapping when user is omitted from response", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          access_token: "token-a",
          refresh_token: "token-b",
          expires_at: 1800000000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const session = await signInWithPassword({
      config: TEST_CONFIG,
      fetchImpl: fakeFetch,
      email,
      password,
    });

    expect(session.accessToken).toBe("token-a");
    expect(session.refreshToken).toBe("token-b");
    expect(session.expiresAt).toBe(1800000000);
    expect(session.user).toBeUndefined();
  });

  test("status code error mapping for password sign-in", async () => {
    const testStatus = async (status: number, expectedKind: string) => {
      const fakeFetch: typeof fetch = async () =>
        new Response(JSON.stringify({ error: "custom_upstream_message" }), { status });

      let caught: unknown;
      try {
        await signInWithPassword({
          config: TEST_CONFIG,
          fetchImpl: fakeFetch,
          email,
          password,
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SupabaseAuthError);
      const authErr = caught as SupabaseAuthError;
      expect(authErr.kind).toBe(expectedKind as any);
      expect(authErr.status).toBe(status);
    };

    await testStatus(400, "invalid_credentials");
    await testStatus(401, "invalid_credentials");
    await testStatus(422, "invalid_credentials");
    await testStatus(429, "rate_limited");
    await testStatus(500, "server");
    await testStatus(502, "server");
    await testStatus(404, "server");
  });

  test("missing config throws not_configured without calling fetch", async () => {
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    };

    let caughtNoUrl: unknown;
    try {
      await signInWithPassword({
        config: { supabaseUrl: "", supabaseAnonKey: "key" },
        fetchImpl: fakeFetch,
        email,
        password,
      });
    } catch (err) {
      caughtNoUrl = err;
    }
    expect(caughtNoUrl).toBeInstanceOf(SupabaseAuthError);
    expect((caughtNoUrl as SupabaseAuthError).kind).toBe("not_configured");
    expect(fetchCalls).toBe(0);

    let caughtNoKey: unknown;
    try {
      await signInWithPassword({
        config: { supabaseUrl: "https://example.test", supabaseAnonKey: "" },
        fetchImpl: fakeFetch,
        email,
        password,
      });
    } catch (err) {
      caughtNoKey = err;
    }
    expect(caughtNoKey).toBeInstanceOf(SupabaseAuthError);
    expect((caughtNoKey as SupabaseAuthError).kind).toBe("not_configured");
    expect(fetchCalls).toBe(0);
  });

  test("non-https auth URL throws not_configured without calling fetch", async () => {
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    };

    let caught: unknown;
    try {
      await signInWithPassword({
        config: { supabaseUrl: "http://auth.example.test", supabaseAnonKey: "k" },
        fetchImpl: fakeFetch,
        email,
        password,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SupabaseAuthError);
    expect((caught as SupabaseAuthError).kind).toBe("not_configured");
    expect(fetchCalls).toBe(0);
  });

  test("loopback http auth URL calls fetch and succeeds", async () => {
    let fetchCalls = 0;
    let calledUrl = "";
    const fakeFetch: typeof fetch = async (url) => {
      fetchCalls += 1;
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          access_token: "fake-access-token",
          refresh_token: "fake-refresh-token",
          expires_at: 1900000000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const session = await signInWithPassword({
      config: { supabaseUrl: "http://127.0.0.1:54321", supabaseAnonKey: "k" },
      fetchImpl: fakeFetch,
      email,
      password,
    });

    expect(fetchCalls).toBe(1);
    expect(calledUrl).toBe("http://127.0.0.1:54321/auth/v1/token?grant_type=password");
    expect(session.accessToken).toBe("fake-access-token");
    expect(session.refreshToken).toBe("fake-refresh-token");
  });

  test("https auth URL with trailing slash calls fetch and succeeds", async () => {
    let fetchCalls = 0;
    let calledUrl = "";
    const fakeFetch: typeof fetch = async (url) => {
      fetchCalls += 1;
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          access_token: "fake-access-token",
          refresh_token: "fake-refresh-token",
          expires_at: 1900000000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const session = await signInWithPassword({
      config: { supabaseUrl: "https://auth.example.test/", supabaseAnonKey: "k" },
      fetchImpl: fakeFetch,
      email,
      password,
    });

    expect(fetchCalls).toBe(1);
    expect(calledUrl).toBe("https://auth.example.test/auth/v1/token?grant_type=password");
    expect(session.accessToken).toBe("fake-access-token");
    expect(session.refreshToken).toBe("fake-refresh-token");
  });

  test("network failure throws network error", async () => {
    const fakeFetch: typeof fetch = async () => {
      throw new Error("DNS resolution failed");
    };

    let caught: unknown;
    try {
      await signInWithPassword({
        config: TEST_CONFIG,
        fetchImpl: fakeFetch,
        email,
        password,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SupabaseAuthError);
    expect((caught as SupabaseAuthError).kind).toBe("network");
  });

  test("response missing access_token or refresh_token throws server error", async () => {
    const fakeFetchNoRefresh: typeof fetch = async () =>
      new Response(JSON.stringify({ access_token: "token-only" }), { status: 200 });

    let caught: unknown;
    try {
      await signInWithPassword({
        config: TEST_CONFIG,
        fetchImpl: fakeFetchNoRefresh,
        email,
        password,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SupabaseAuthError);
    expect((caught as SupabaseAuthError).kind).toBe("server");
  });

  test("error messages contain none of the sensitive email, password, or tokens", async () => {
    const sensitiveEmail = "secret-user-email@private.invalid";
    const sensitivePassword = "my-secret-plain-password-xyz";
    const sensitiveToken = "token-secret-1234567890";

    const testErrors = [
      new SupabaseAuthError("not_configured"),
      new SupabaseAuthError("invalid_credentials", 401),
      new SupabaseAuthError("session_expired", 401),
      new SupabaseAuthError("rate_limited", 429),
      new SupabaseAuthError("network"),
      new SupabaseAuthError("server", 500),
    ];

    for (const err of testErrors) {
      expect(err.message.includes(sensitiveEmail)).toBe(false);
      expect(err.message.includes(sensitivePassword)).toBe(false);
      expect(err.message.includes(sensitiveToken)).toBe(false);
      expect(String(err).includes(sensitiveEmail)).toBe(false);
      expect(String(err).includes(sensitivePassword)).toBe(false);
      expect(String(err).includes(sensitiveToken)).toBe(false);
    }
  });
});

describe("refreshSession", () => {
  const refreshToken = "existing-refresh-token-value";

  test("sends exact URL, method, headers, and body", async () => {
    let calledUrl = "";
    let calledInit: RequestInit | undefined;

    const fakeFetch: typeof fetch = async (url, init) => {
      calledUrl = String(url);
      calledInit = init;
      return new Response(
        JSON.stringify({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
          expires_at: 1900000000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const session = await refreshSession({
      config: TEST_CONFIG,
      fetchImpl: fakeFetch,
      refreshToken,
    });

    expect(calledUrl).toBe("https://example.test/auth/v1/token?grant_type=refresh_token");
    expect(calledInit?.method).toBe("POST");
    expect(calledInit?.headers).toEqual({
      "apikey": TEST_CONFIG.supabaseAnonKey,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(calledInit?.body))).toEqual({
      refresh_token: refreshToken,
    });
    expect(session.accessToken).toBe("new-access-token");
    expect(session.refreshToken).toBe("new-refresh-token");
    expect(session.expiresAt).toBe(1900000000);
  });

  test("status code error mapping for refresh session", async () => {
    const testStatus = async (status: number, expectedKind: string) => {
      const fakeFetch: typeof fetch = async () =>
        new Response(JSON.stringify({ error: "upstream_error" }), { status });

      let caught: unknown;
      try {
        await refreshSession({
          config: TEST_CONFIG,
          fetchImpl: fakeFetch,
          refreshToken,
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(SupabaseAuthError);
      const authErr = caught as SupabaseAuthError;
      expect(authErr.kind).toBe(expectedKind as any);
      expect(authErr.status).toBe(status);
    };

    await testStatus(400, "session_expired");
    await testStatus(401, "session_expired");
    await testStatus(403, "session_expired");
    await testStatus(422, "session_expired");
    await testStatus(429, "rate_limited");
    await testStatus(500, "server");
  });

  test("missing config throws not_configured without calling fetch", async () => {
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    };

    let caught: unknown;
    try {
      await refreshSession({
        config: { supabaseUrl: "", supabaseAnonKey: "" },
        fetchImpl: fakeFetch,
        refreshToken,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SupabaseAuthError);
    expect((caught as SupabaseAuthError).kind).toBe("not_configured");
    expect(fetchCalls).toBe(0);
  });

  test("non-https auth URL throws not_configured without calling fetch", async () => {
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    };

    let caught: unknown;
    try {
      await refreshSession({
        config: { supabaseUrl: "http://auth.example.test", supabaseAnonKey: "k" },
        fetchImpl: fakeFetch,
        refreshToken,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SupabaseAuthError);
    expect((caught as SupabaseAuthError).kind).toBe("not_configured");
    expect(fetchCalls).toBe(0);
  });

  test("loopback http auth URL calls fetch and succeeds", async () => {
    let fetchCalls = 0;
    let calledUrl = "";
    const fakeFetch: typeof fetch = async (url) => {
      fetchCalls += 1;
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
          expires_at: 1900000000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const session = await refreshSession({
      config: { supabaseUrl: "http://127.0.0.1:54321", supabaseAnonKey: "k" },
      fetchImpl: fakeFetch,
      refreshToken,
    });

    expect(fetchCalls).toBe(1);
    expect(calledUrl).toBe("http://127.0.0.1:54321/auth/v1/token?grant_type=refresh_token");
    expect(session.accessToken).toBe("new-access-token");
    expect(session.refreshToken).toBe("new-refresh-token");
  });

  test("https auth URL with trailing slash calls fetch and succeeds", async () => {
    let fetchCalls = 0;
    let calledUrl = "";
    const fakeFetch: typeof fetch = async (url) => {
      fetchCalls += 1;
      calledUrl = String(url);
      return new Response(
        JSON.stringify({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
          expires_at: 1900000000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const session = await refreshSession({
      config: { supabaseUrl: "https://auth.example.test/", supabaseAnonKey: "k" },
      fetchImpl: fakeFetch,
      refreshToken,
    });

    expect(fetchCalls).toBe(1);
    expect(calledUrl).toBe("https://auth.example.test/auth/v1/token?grant_type=refresh_token");
    expect(session.accessToken).toBe("new-access-token");
    expect(session.refreshToken).toBe("new-refresh-token");
  });

  test("network failure throws network error", async () => {
    const fakeFetch: typeof fetch = async () => {
      throw new Error("network down");
    };

    let caught: unknown;
    try {
      await refreshSession({
        config: TEST_CONFIG,
        fetchImpl: fakeFetch,
        refreshToken,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SupabaseAuthError);
    expect((caught as SupabaseAuthError).kind).toBe("network");
  });

  test("response missing token throws server error", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ access_token: "only-access" }), { status: 200 });

    let caught: unknown;
    try {
      await refreshSession({
        config: TEST_CONFIG,
        fetchImpl: fakeFetch,
        refreshToken,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SupabaseAuthError);
    expect((caught as SupabaseAuthError).kind).toBe("server");
  });
});

describe("sessionNeedsRefresh", () => {
  const expiresAt = 1000;
  const skew = 120;

  test("just outside skew returns false", () => {
    // 1000 - 879 = 121 seconds remaining (> 120 skew)
    expect(sessionNeedsRefresh({ expiresAt }, 879, skew)).toBe(false);
  });

  test("at skew boundary returns true", () => {
    // 1000 - 880 = 120 seconds remaining (<= 120 skew)
    expect(sessionNeedsRefresh({ expiresAt }, 880, skew)).toBe(true);
  });

  test("just inside skew returns true", () => {
    // 1000 - 881 = 119 seconds remaining (< 120 skew)
    expect(sessionNeedsRefresh({ expiresAt }, 881, skew)).toBe(true);
  });

  test("already expired returns true", () => {
    // 1000 - 1050 = -50 seconds remaining
    expect(sessionNeedsRefresh({ expiresAt }, 1050, skew)).toBe(true);
  });

  test("default skew is 120 seconds", () => {
    expect(sessionNeedsRefresh({ expiresAt }, 879)).toBe(false);
    expect(sessionNeedsRefresh({ expiresAt }, 880)).toBe(true);
  });
});
