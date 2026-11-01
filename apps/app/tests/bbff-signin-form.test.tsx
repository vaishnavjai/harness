/** @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
  BbffSignInForm,
  isSignInSubmitDisabled,
} from "../src/react-app/domains/cloud/bbff-signin-form";
import { BbffAuthProvider } from "../src/react-app/domains/cloud/bbff-auth-provider";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";

function createMockTokenProvider(): AccessTokenProvider {
  return {
    async getToken() {
      return null;
    },
    async getSession() {
      return null;
    },
    async setSession() {},
    async signOut() {},
    subscribe() {
      return () => {};
    },
  };
}

describe("BbffSignInForm", () => {
  describe("isSignInSubmitDisabled", () => {
    test("is disabled when busy is true", () => {
      expect(
        isSignInSubmitDisabled({
          busy: true,
          email: "user@example.com",
          password: "password123",
        }),
      ).toBe(true);
    });

    test("is disabled when email is empty or whitespace", () => {
      expect(
        isSignInSubmitDisabled({
          busy: false,
          email: "",
          password: "password123",
        }),
      ).toBe(true);
      expect(
        isSignInSubmitDisabled({
          busy: false,
          email: "   ",
          password: "password123",
        }),
      ).toBe(true);
    });

    test("is disabled when password is empty", () => {
      expect(
        isSignInSubmitDisabled({
          busy: false,
          email: "user@example.com",
          password: "",
        }),
      ).toBe(true);
    });

    test("is enabled when not busy and both email and password are provided", () => {
      expect(
        isSignInSubmitDisabled({
          busy: false,
          email: "user@example.com",
          password: "password123",
        }),
      ).toBe(false);
    });
  });

  describe("rendering", () => {
    const originalWindow = globalThis.window;

    afterEach(() => {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: originalWindow,
      });
    });

    test("renders email and password inputs with correct types and autocomplete", () => {
      const mockProvider = createMockTokenProvider();
      const markup = renderToStaticMarkup(
        <BbffAuthProvider tokenProvider={mockProvider}>
          <BbffSignInForm isConfigured={true} />
        </BbffAuthProvider>,
      );

      expect(markup).toContain('type="email"');
      expect(markup.toLowerCase()).toContain('autocomplete="username"');
      expect(markup).toContain('type="password"');
      expect(markup.toLowerCase()).toContain('autocomplete="current-password"');
      expect(markup).toContain("Sign in");
      expect(markup).toContain("Need an account? Ask your administrator.");
      expect(markup).toContain("Show");
    });

    test("renders friendly not-configured text when isConfigured is false", () => {
      const mockProvider = createMockTokenProvider();
      const markup = renderToStaticMarkup(
        <BbffAuthProvider tokenProvider={mockProvider}>
          <BbffSignInForm isConfigured={false} />
        </BbffAuthProvider>,
      );

      expect(markup).toContain("This build has no sign-in service configured.");
      expect(markup).toContain('role="alert"');
      expect(markup).not.toContain('autocomplete="username"');
      expect(markup).not.toContain('autocomplete="current-password"');
    });

    test("renders form when service settings are available without isConfigured prop", () => {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: {
          __HARNESS_ELECTRON__: {
            meta: {
              distribution: {
                supabaseUrl: "https://example.test",
                supabaseAnonKey: "test-anon-key",
              },
            },
          },
        },
      });

      const mockProvider = createMockTokenProvider();
      const markup = renderToStaticMarkup(
        <BbffAuthProvider tokenProvider={mockProvider}>
          <BbffSignInForm />
        </BbffAuthProvider>,
      );

      expect(markup).toContain('type="email"');
      expect(markup).toContain('type="password"');
      expect(markup).toContain("Sign in");
      expect(markup).not.toContain("This build has no sign-in service configured.");
    });

    test("renders not-configured text when no service settings are available without isConfigured prop", () => {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: undefined,
      });

      const mockProvider = createMockTokenProvider();
      const markup = renderToStaticMarkup(
        <BbffAuthProvider tokenProvider={mockProvider}>
          <BbffSignInForm />
        </BbffAuthProvider>,
      );

      expect(markup).toContain("This build has no sign-in service configured.");
      expect(markup).toContain('role="alert"');
      expect(markup).not.toContain('autocomplete="username"');
      expect(markup).not.toContain('autocomplete="current-password"');
    });
  });
});
