import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { BbffDataError } from "../src/app/lib/bbff-data";
import {
  createBbffLocationApi,
  locationErrorKey,
  regionRejectionKey,
  validateRegion,
  type RegionRejection,
} from "../src/app/lib/bbff-location";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";

const BASE = "https://fake-project.supabase.test";
const CONFIG = { supabaseUrl: BASE, supabaseAnonKey: "fake-anon-key" };
const COLUMNS = "ad_location,region,precise_location,lat,lon";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
type Reply = Response | Error;

function fakeFetch(replies: Reply[]) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const next = replies.shift() ?? new Response("[]", { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { impl, calls };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function sessionFor(userId: string, token: string): SupabaseSession {
  return { accessToken: token, refreshToken: `refresh-${userId}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function fakeProvider(initial: SupabaseSession | null): AccessTokenProvider {
  let session = initial;
  return {
    getToken: async () => session?.accessToken ?? null,
    getSession: async () => session,
    setSession: async (next) => {
      session = next;
    },
    signOut: async () => {
      session = null;
    },
    subscribe: () => () => {},
  };
}

async function rejection(promise: Promise<unknown>): Promise<BbffDataError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BbffDataError);
    return error as BbffDataError;
  }
  throw new Error("expected the call to reject");
}

// The same table is used by the Edge Function test (edge/bbff-n8n-chat/handler.test.ts) for `validRegion`.
const ACCEPTED: Array<[string, string]> = [
  ["Zürich", "Zürich"],
  ["São Paulo, Brazil", "São Paulo, Brazil"],
  ["St. John's", "St. John's"],
  ["東京", "東京"],
  ["Washington, D.C.", "Washington, D.C."],
  ["  Ho   Chi  Minh City  ", "Ho Chi Minh City"],
  ["Aix-en-Provence", "Aix-en-Provence"],
  ["München 80331", "München 80331"],
  ["Москва", "Москва"],
  ["القاهرة", "القاهرة"],
  ["Ab", "Ab"],
  ["a".repeat(80), "a".repeat(80)],
];
const REJECTED: Array<[unknown, RegionRejection]> = [
  ["", "too_short"],
  ["   ", "too_short"],
  ["a", "too_short"],
  ["a".repeat(81), "too_long"],
  ["<script>", "invalid_chars"],
  ["http://x.y", "invalid_chars"],
  ["https://example.com/path", "invalid_chars"],
  ["example.com", "invalid_chars"],
  ["www.example.com", "invalid_chars"],
  ["x.y", "invalid_chars"],
  ["line1\nline2", "invalid_chars"],
  ["Zürich\n", "invalid_chars"],
  ["tab\there", "invalid_chars"],
  ["\u0000ab", "invalid_chars"],
  ["(Zurich)", "invalid_chars"],
  ["[Zurich]", "invalid_chars"],
  ["{Zurich}", "invalid_chars"],
  ["Zürich; DROP TABLE", "invalid_chars"],
  ["a@b.c", "invalid_chars"],
  ["a/b", "invalid_chars"],
  ["..", "invalid_chars"],
  ["--", "invalid_chars"],
  ["Zürich_1", "invalid_chars"],
  ["Zürich 🙂", "invalid_chars"],
  ["St. John’s", "invalid_chars"],
  [123, "invalid_chars"],
  [null, "invalid_chars"],
  [undefined, "invalid_chars"],
  [{}, "invalid_chars"],
  [["Zürich"], "invalid_chars"],
];

describe("region validation", () => {
  test("accepts city and region names in any language and returns them trimmed with single spaces", () => {
    for (const [input, value] of ACCEPTED) expect(validateRegion(input)).toEqual({ ok: true, value });
  });

  test("rejects URLs, markup, brackets, newlines, control characters, bad lengths and non-text, each with a reason", () => {
    for (const [input, reason] of REJECTED) expect(validateRegion(input)).toEqual({ ok: false, reason });
  });

  test("the limits are 2 and 80 characters, counted as characters (not UTF-16 units)", () => {
    expect(validateRegion("東京").ok).toBe(true);
    expect(validateRegion("𠮷野").ok).toBe(true);
    expect(validateRegion("𠮷".repeat(80)).ok).toBe(true);
    expect(validateRegion("𠮷".repeat(81))).toEqual({ ok: false, reason: "too_long" });
  });

  test("every reason and every data error kind has a short English message", () => {
    for (const reason of ["too_short", "too_long", "invalid_chars"] as const) {
      const key = regionRejectionKey(reason);
      expect(key).toBe(`bbff_feature.location.field_${reason}`);
      expect(t(key)).not.toBe(key);
    }
    const kinds = ["unauthorized", "forbidden", "not_found", "rate_limited", "server", "network", "bad_request", "not_configured"] as const;
    for (const kind of kinds) {
      const key = locationErrorKey(new BbffDataError(kind));
      expect(key).toBe(`bbff_feature.location.error_${kind}`);
      expect(t(key)).not.toBe(key);
    }
    expect(locationErrorKey(new Error("boom"))).toBe("bbff_feature.location.error_server");
    expect(t("bbff_feature.location.title")).toBe("Location");
  });
});

describe("location consent calls go through the data client with the user's token", () => {
  function api(replies: Reply[], session: SupabaseSession | null = sessionFor("user-a", "token-a")) {
    const mock = fakeFetch(replies);
    return {
      location: createBbffLocationApi({ fetchImpl: mock.impl, tokenProvider: fakeProvider(session), config: CONFIG }),
      calls: mock.calls,
    };
  }

  /** The two timestamps of a write must be the same moment, taken during the call. */
  function writtenAt(body: Record<string, unknown>, key: string, before: number, after: number) {
    const value = body[key];
    expect(typeof value).toBe("string");
    const ms = Date.parse(value as string);
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(ms).toBeLessThanOrEqual(after);
    return value;
  }

  test("get reads only the signed-in user's row and never exposes coordinates", async () => {
    const { location, calls } = api([
      json([{ ad_location: true, region: " Zürich ", precise_location: true, lat: 47.3769, lon: 8.5417 }]),
      json([]),
    ]);
    const consent = await location.get();
    expect(consent).toEqual({ enabled: true, region: "Zürich", precise: true, hasCoordinates: true });
    expect(JSON.stringify(consent)).not.toContain("47.37");
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/rest/v1/user_consent`);
    expect(url.searchParams.get("select")).toBe(COLUMNS);
    expect(url.searchParams.get("user_id")).toBe("eq.user-a");
    expect(url.searchParams.get("limit")).toBe("1");
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.headers.Authorization).toBe("Bearer token-a");
    expect(calls[0]!.headers.apikey).toBe("fake-anon-key");

    expect(await location.get()).toBeNull();
  });

  test("get treats a missing region, false flags and null coordinates as plain off", async () => {
    const { location } = api([json([{ ad_location: false, region: null, precise_location: false, lat: null, lon: null }])]);
    expect(await location.get()).toEqual({ enabled: false, region: null, precise: false, hasCoordinates: false });
  });

  test("grant upserts the exact row: consent on, precise off, no coordinates, the region as typed after normalizing", async () => {
    const { location, calls } = api([json([{ ad_location: true, region: "St. John's", precise_location: false, lat: null, lon: null }], 201)]);
    const before = Date.now();
    const consent = await location.grant("  St.   John's ");
    const after = Date.now();
    expect(consent).toEqual({ enabled: true, region: "St. John's", precise: false, hasCoordinates: false });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/rest/v1/user_consent`);
    expect(url.searchParams.get("on_conflict")).toBe("user_id");
    expect(call.method).toBe("POST");
    expect(call.headers.Prefer).toBe("resolution=merge-duplicates,return=representation");
    expect(call.headers.Authorization).toBe("Bearer token-a");
    expect(call.headers.apikey).toBe("fake-anon-key");
    const body = JSON.parse(call.body!);
    const stamp = writtenAt(body, "granted_at", before, after);
    expect(body).toEqual({
      user_id: "user-a",
      ad_location: true,
      precise_location: false,
      region: "St. John's",
      lat: null,
      lon: null,
      granted_at: stamp,
      updated_at: stamp,
    });
    // The region is in the body, never in the URL.
    expect(call.url).not.toContain("John");
  });

  test("the user id comes from the session (also from the token's sub claim), never from the caller", async () => {
    const payload = btoa(JSON.stringify({ sub: "user-from-token" })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const { location, calls } = api([json([{ ad_location: true, region: "Bern" }])], {
      accessToken: `header.${payload}.sig`,
      refreshToken: "r",
      expiresAt: 4_000_000_000,
    });
    await location.grant("Bern");
    expect(JSON.parse(calls[0]!.body!).user_id).toBe("user-from-token");
    expect(calls[0]!.headers.Authorization).toBe(`Bearer header.${payload}.sig`);
  });

  test("an invalid region or no session sends nothing, and the error never contains the text", async () => {
    const invalid = api([]);
    const secret = "http://secret.example/path";
    const error = await rejection(invalid.location.grant(secret));
    expect(error.kind).toBe("bad_request");
    expect(error.message).not.toContain("secret");
    expect(invalid.calls).toHaveLength(0);
    expect((await rejection(invalid.location.grant("a"))).kind).toBe("bad_request");
    expect((await rejection(invalid.location.grant(undefined as unknown as string))).kind).toBe("bad_request");
    expect(invalid.calls).toHaveLength(0);

    const signedOut = api([], null);
    expect((await rejection(signedOut.location.grant("Bern"))).kind).toBe("unauthorized");
    expect((await rejection(signedOut.location.revoke())).kind).toBe("unauthorized");
    expect((await rejection(signedOut.location.dropPrecise())).kind).toBe("unauthorized");
    expect((await rejection(signedOut.location.get())).kind).toBe("unauthorized");
    expect(signedOut.calls).toHaveLength(0);
  });

  test("revoke upserts the web app's revoke row: off, region and coordinates cleared, granted_at null", async () => {
    const { location, calls } = api([json([{ ad_location: false, region: null, precise_location: false, lat: null, lon: null }])]);
    const before = Date.now();
    const consent = await location.revoke();
    const after = Date.now();
    expect(consent).toEqual({ enabled: false, region: null, precise: false, hasCoordinates: false });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(new URL(call.url).searchParams.get("on_conflict")).toBe("user_id");
    expect(call.headers.Prefer).toBe("resolution=merge-duplicates,return=representation");
    const body = JSON.parse(call.body!);
    const stamp = writtenAt(body, "updated_at", before, after);
    expect(body).toEqual({
      user_id: "user-a",
      ad_location: false,
      precise_location: false,
      region: null,
      lat: null,
      lon: null,
      granted_at: null,
      updated_at: stamp,
    });
  });

  test("dropPrecise patches only the user's row, clearing the precise flag and coordinates and keeping consent and region", async () => {
    const { location, calls } = api([
      json([{ ad_location: true, region: "Zürich", precise_location: false, lat: null, lon: null }]),
      json([]),
    ]);
    const before = Date.now();
    const consent = await location.dropPrecise();
    const after = Date.now();
    expect(consent).toEqual({ enabled: true, region: "Zürich", precise: false, hasCoordinates: false });
    const call = calls[0]!;
    const url = new URL(call.url);
    expect(call.method).toBe("PATCH");
    expect(url.pathname).toBe("/rest/v1/user_consent");
    expect(url.searchParams.get("user_id")).toBe("eq.user-a");
    expect(url.searchParams.get("select")).toBe(COLUMNS);
    const body = JSON.parse(call.body!);
    const stamp = writtenAt(body, "updated_at", before, after);
    expect(body).toEqual({ precise_location: false, lat: null, lon: null, updated_at: stamp });
    expect(body.ad_location).toBeUndefined();
    expect(body.region).toBeUndefined();

    // No row of the user's own: nothing was updated.
    expect((await rejection(location.dropPrecise())).kind).toBe("not_found");
  });

  test("server errors arrive as typed kinds", async () => {
    const { location } = api([new Response("", { status: 500 }), new Error("offline"), new Response("", { status: 403 }), new Response("", { status: 429 })]);
    expect((await rejection(location.get())).kind).toBe("server");
    expect((await rejection(location.revoke())).kind).toBe("network");
    expect((await rejection(location.grant("Bern"))).kind).toBe("forbidden");
    expect((await rejection(location.dropPrecise())).kind).toBe("rate_limited");
  });

  test("an empty answer to a write is a server error, not a success", async () => {
    const { location } = api([json([]), json([])]);
    expect((await rejection(location.grant("Bern"))).kind).toBe("server");
    expect((await rejection(location.revoke())).kind).toBe("server");
  });

  test("nothing in the lib or the settings page asks the system for a position or logs", () => {
    const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
    for (const file of [
      "../src/app/lib/bbff-location.ts",
      "../src/react-app/domains/bbff-location/use-bbff-location.ts",
      "../src/react-app/domains/bbff-location/bbff-location-settings.tsx",
    ]) {
      const source = read(file);
      expect(source).not.toMatch(/geolocation|getCurrentPosition|watchPosition/i);
      expect(source).not.toMatch(/console\.|toast/i);
    }
  });
});
