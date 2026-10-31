import { describe, expect, test } from "bun:test";

import {
  createBbffSignInError,
  getBbffSignInErrorText,
  initialBbffAuthState,
  resolveBbffAuthState,
  transitionBbffAuthState,
  validateSignInCredentials,
  type BbffAuthState,
} from "../src/react-app/domains/cloud/bbff-auth-state";
import type { SupabaseAuthErrorKind, SupabaseSession } from "../src/app/lib/supabase-auth";

describe("bbff-auth-state", () => {
  describe("error mapping", () => {
    test("every error kind maps to the exact friendly text", () => {
      expect(getBbffSignInErrorText("invalid_credentials")).toBe("Wrong email or password.");
      expect(getBbffSignInErrorText("rate_limited")).toBe("Too many attempts. Wait a minute and try again.");
      expect(getBbffSignInErrorText("network")).toBe("Could not reach the service. Check your connection.");
      expect(getBbffSignInErrorText("server")).toBe("The service had a problem. Please try again.");
      expect(getBbffSignInErrorText("not_configured")).toBe("This build has no sign-in service configured.");
      expect(getBbffSignInErrorText("session_expired")).toBe("Your session has expired. Please sign in again.");
    });

    test("createBbffSignInError returns structured error with kind and text", () => {
      const kinds: SupabaseAuthErrorKind[] = [
        "invalid_credentials",
        "rate_limited",
        "network",
        "server",
        "not_configured",
        "session_expired",
      ];
      for (const kind of kinds) {
        const err = createBbffSignInError(kind);
        expect(err.kind).toBe(kind);
        expect(err.text).toBe(getBbffSignInErrorText(kind));
      }
    });

    test("no secret ever appears in the produced text", () => {
      const secrets = [
        "super-secret-password-12345",
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dummy.signature",
        "sbp_secret_access_token_abc123",
        "supabase-anon-key-secret-xyz",
      ];

      const kinds: SupabaseAuthErrorKind[] = [
        "invalid_credentials",
        "rate_limited",
        "network",
        "server",
        "not_configured",
        "session_expired",
      ];

      for (const kind of kinds) {
        const text = getBbffSignInErrorText(kind);
        for (const secret of secrets) {
          expect(text).not.toContain(secret);
        }
      }
    });
  });

  describe("transitions", () => {
    const mockSession: SupabaseSession = {
      accessToken: "access-token-123",
      refreshToken: "refresh-token-456",
      expiresAt: 1800000000,
      user: {
        id: "user-uuid-1",
        email: "alice@example.com",
      },
    };

    test("transitions checking -> signed_in when a session is provided", () => {
      expect(initialBbffAuthState.status).toBe("checking");
      expect(initialBbffAuthState.user).toBeNull();

      const next = transitionBbffAuthState(initialBbffAuthState, mockSession);
      expect(next.status).toBe("signed_in");
      expect(next.user).toEqual({
        id: "user-uuid-1",
        email: "alice@example.com",
      });
    });

    test("transitions checking -> signed_out when null is provided", () => {
      const next = transitionBbffAuthState(initialBbffAuthState, null);
      expect(next.status).toBe("signed_out");
      expect(next.user).toBeNull();
    });

    test("transitions checking -> signed_out when undefined is provided", () => {
      const next = transitionBbffAuthState(initialBbffAuthState, undefined);
      expect(next.status).toBe("signed_out");
      expect(next.user).toBeNull();
    });

    test("transitions signed_in -> signed_out on null session", () => {
      const signedInState: BbffAuthState = {
        status: "signed_in",
        user: { id: "user-uuid-1", email: "alice@example.com" },
      };

      const next = transitionBbffAuthState(signedInState, null);
      expect(next.status).toBe("signed_out");
      expect(next.user).toBeNull();
    });

    test("resolveBbffAuthState handles session without user gracefully", () => {
      const sessionWithoutUser: SupabaseSession = {
        accessToken: "tok",
        refreshToken: "ref",
        expiresAt: 12345,
      };
      const state = resolveBbffAuthState(sessionWithoutUser);
      expect(state.status).toBe("signed_in");
      expect(state.user).toBeNull();
    });
  });

  describe("credential validation", () => {
    test("trims email whitespace", () => {
      const res = validateSignInCredentials("   user@example.com   ", "secret123");
      expect(res.valid).toBe(true);
      expect(res.trimmedEmail).toBe("user@example.com");
    });

    test("refuses empty or whitespace-only email without network call", () => {
      expect(validateSignInCredentials("", "secret123").valid).toBe(false);
      expect(validateSignInCredentials("   ", "secret123").valid).toBe(false);
    });

    test("refuses empty password without network call", () => {
      expect(validateSignInCredentials("user@example.com", "").valid).toBe(false);
    });
  });
});
