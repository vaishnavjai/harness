import { describe, expect, test } from "bun:test";
import { isSupabaseConfigured, readSupabaseConfig } from "../src/app/lib/supabase-config";

describe("readSupabaseConfig", () => {
  test("env values win over distribution values", () => {
    const config = readSupabaseConfig({
      env: {
        VITE_SUPABASE_URL: "https://env.example.test",
        VITE_SUPABASE_ANON_KEY: "env-anon-key",
      },
      distribution: {
        supabaseUrl: "https://dist.example.test",
        supabaseAnonKey: "dist-anon-key",
      },
    });

    expect(config).toEqual({
      supabaseUrl: "https://env.example.test",
      supabaseAnonKey: "env-anon-key",
    });
  });

  test("falls back to distribution values when env is absent or empty", () => {
    const configFromEmptyEnv = readSupabaseConfig({
      env: {
        VITE_SUPABASE_URL: "   ",
        VITE_SUPABASE_ANON_KEY: "",
      },
      distribution: {
        supabaseUrl: "https://dist.example.test",
        supabaseAnonKey: "dist-anon-key",
      },
    });

    expect(configFromEmptyEnv).toEqual({
      supabaseUrl: "https://dist.example.test",
      supabaseAnonKey: "dist-anon-key",
    });

    const configFromNoEnv = readSupabaseConfig({
      env: {},
      distribution: {
        supabaseUrl: "https://dist.example.test",
        supabaseAnonKey: "dist-anon-key",
      },
    });

    expect(configFromNoEnv).toEqual({
      supabaseUrl: "https://dist.example.test",
      supabaseAnonKey: "dist-anon-key",
    });
  });

  test("trims leading and trailing whitespace", () => {
    const config = readSupabaseConfig({
      env: {
        VITE_SUPABASE_URL: "  https://example.test  ",
        VITE_SUPABASE_ANON_KEY: "  trimmed-anon-key  ",
      },
      distribution: {},
    });

    expect(config).toEqual({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "trimmed-anon-key",
    });
  });

  test("strips trailing slash from URL", () => {
    const configSingleSlash = readSupabaseConfig({
      env: {
        VITE_SUPABASE_URL: "https://example.test/",
        VITE_SUPABASE_ANON_KEY: "key",
      },
    });
    expect(configSingleSlash.supabaseUrl).toBe("https://example.test");

    const configMultipleSlashes = readSupabaseConfig({
      env: {
        VITE_SUPABASE_URL: "https://example.test///",
        VITE_SUPABASE_ANON_KEY: "key",
      },
    });
    expect(configMultipleSlashes.supabaseUrl).toBe("https://example.test");
  });

  test("defaults to empty strings when neither env nor distribution provides values", () => {
    const config = readSupabaseConfig({
      env: {},
      distribution: {},
    });

    expect(config).toEqual({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
  });
});

describe("isSupabaseConfigured", () => {
  test("returns true for valid https URL and non-empty key", () => {
    expect(
      isSupabaseConfigured({
        supabaseUrl: "https://example.test",
        supabaseAnonKey: "anon-key-123",
      }),
    ).toBe(true);
  });

  test("returns true for loopback http URLs and non-empty key", () => {
    expect(
      isSupabaseConfigured({
        supabaseUrl: "http://localhost:54321",
        supabaseAnonKey: "anon-key-123",
      }),
    ).toBe(true);

    expect(
      isSupabaseConfigured({
        supabaseUrl: "http://127.0.0.1:54321",
        supabaseAnonKey: "anon-key-123",
      }),
    ).toBe(true);

    expect(
      isSupabaseConfigured({
        supabaseUrl: "http://[::1]:54321",
        supabaseAnonKey: "anon-key-123",
      }),
    ).toBe(true);
  });

  test("returns false for non-loopback http URL", () => {
    expect(
      isSupabaseConfigured({
        supabaseUrl: "http://remote.example.test",
        supabaseAnonKey: "anon-key-123",
      }),
    ).toBe(false);
  });

  test("returns false for non-http/https protocols", () => {
    expect(
      isSupabaseConfigured({
        supabaseUrl: "ftp://example.test",
        supabaseAnonKey: "anon-key-123",
      }),
    ).toBe(false);
  });

  test("returns false when URL or key is missing or empty", () => {
    expect(isSupabaseConfigured(null)).toBe(false);
    expect(isSupabaseConfigured(undefined)).toBe(false);
    expect(isSupabaseConfigured({ supabaseUrl: "", supabaseAnonKey: "key" })).toBe(false);
    expect(isSupabaseConfigured({ supabaseUrl: "   ", supabaseAnonKey: "key" })).toBe(false);
    expect(isSupabaseConfigured({ supabaseUrl: "https://example.test", supabaseAnonKey: "" })).toBe(false);
    expect(isSupabaseConfigured({ supabaseUrl: "https://example.test", supabaseAnonKey: "   " })).toBe(false);
  });

  test("returns false for invalid URL strings", () => {
    expect(
      isSupabaseConfigured({
        supabaseUrl: "http://not a valid url",
        supabaseAnonKey: "key",
      }),
    ).toBe(false);
  });
});
