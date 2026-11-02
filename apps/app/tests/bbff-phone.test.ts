import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { BbffDataError, type BbffDataErrorKind } from "../src/app/lib/bbff-data";
import { createAccessTokenProvider, type AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import {
  PIN_PATTERN,
  PHONE_FUNCTION,
  createBbffPhoneApi,
  isPhoneLinked,
  isValidPin,
  mapPhoneState,
  maskPhone,
  phoneErrorKey,
} from "../src/app/lib/bbff-phone";
import { t } from "../src/i18n";

// The real data client and the real token provider; only fetch (the network) and the session store are fake.
// The fake database imitates PostgREST for one table: it honours `select=` and the `pin_hash=not.is.null`
// filter, so a request that asked for `pin_hash` would get it back (and these tests would see it).

const BASE = "https://fake-project.supabase.test";
const CONFIG = { supabaseUrl: BASE, supabaseAnonKey: "fake-anon-key" };
const ME = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-11-02T12:00:00Z");
const PHONE = "+15555551234";
const HASH = "00112233445566778899aabbccddeeff:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

type Call = { url: URL; method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal | null };
type Row = Record<string, unknown>;

let calls: Call[] = [];
let row: Row | null = null;
let handler: ((call: Call) => Response | Promise<Response> | undefined) | null = null;
const originalFetch = globalThis.fetch;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function session(userId: string, n = 1): SupabaseSession {
  return { accessToken: `token-${n}`, refreshToken: `refresh-${n}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function provider(initial: SupabaseSession | null = session(ME)): AccessTokenProvider {
  let stored = initial;
  return createAccessTokenProvider({
    readSession: async () => stored,
    storeSession: async (next) => {
      stored = next;
    },
    clearSession: async () => {
      stored = null;
    },
    config: CONFIG,
  });
}

function api(initial?: SupabaseSession | null) {
  return createBbffPhoneApi({ tokenProvider: provider(initial), config: CONFIG });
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

const settingsGets = () => calls.filter((c) => c.url.pathname === "/rest/v1/user_settings");
const fnCalls = () => calls.filter((c) => c.url.pathname === `/functions/v1/${PHONE_FUNCTION}`);

beforeEach(() => {
  setSystemTime(new Date(NOW));
  calls = [];
  row = null;
  handler = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
      signal: init?.signal,
    };
    calls.push(call);
    const forced = handler?.(call);
    if (forced) return forced;
    if (call.url.pathname === "/rest/v1/user_settings" && call.method === "GET") {
      if (call.url.searchParams.get("pin_hash") === "not.is.null") {
        return json(row && row.pin_hash != null ? [{ user_id: ME }] : []);
      }
      const columns = (call.url.searchParams.get("select") ?? "*").split(",");
      return json(row ? [Object.fromEntries(columns.filter((c) => c in row!).map((c) => [c, row![c]]))] : []);
    }
    return json({}, 404);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setSystemTime();
});

describe("PIN validation", () => {
  test("accepts exactly 4 to 6 ASCII digits and nothing else", () => {
    const valid = ["1234", "12345", "123456", "0000", "000000", "0123"];
    const invalid: unknown[] = [
      "", "1", "12", "123", "1234567", "12345678901234567890", "abcd", "12a4", "1234a", "12 34", " 1234", "1234 ", " ", "1234\n", "\n1234",
      "-1234", "+1234", "1.234", "1e34", "0x1234", "１２３４", "١٢٣٤", "1234\u0000", 1234, 123456, 0, null, undefined, true, ["1234"], { pin: "1234" },
    ];
    for (const pin of valid) {
      expect(isValidPin(pin)).toBe(true);
      expect(PIN_PATTERN.test(pin)).toBe(true);
    }
    for (const pin of invalid) expect(isValidPin(pin)).toBe(false);
    // the same pattern as the Edge Function and the cloud app
    expect(PIN_PATTERN.source).toBe("^\\d{4,6}$");
  });
});

describe("maskPhone", () => {
  test("keeps only the last 4 digits (last 2 for numbers under 6 digits) and never the number", () => {
    expect(maskPhone("+15555551234")).toBe("1234");
    expect(maskPhone("(555) 555-1234")).toBe("1234");
    expect(maskPhone("+44 20 7946 0958")).toBe("0958");
    expect(maskPhone("12345")).toBe("45");
    expect(maskPhone("+1 555")).toBe("55");
    expect(maskPhone("")).toBeNull();
    expect(maskPhone("no digits")).toBeNull();
    expect(maskPhone(null)).toBeNull();
    expect(maskPhone(undefined)).toBeNull();
    expect(maskPhone(15555551234)).toBeNull();
  });
});

describe("mapPhoneState", () => {
  const future = new Date(NOW + 5 * 60_000).toISOString();

  test("no row: nothing linked, no code, no PIN", () => {
    expect(mapPhoneState(null, false, NOW)).toEqual({ phoneLast4: null, phoneVerified: false, linkCode: null, pinSet: false, pinLocked: false });
    expect(mapPhoneState(undefined, false, NOW)).toEqual(mapPhoneState(null, false, NOW));
  });

  test("a linked, verified phone is shown by its last digits only", () => {
    const state = mapPhoneState({ phone: PHONE, phone_verified_at: "2026-11-01T10:00:00Z", pin_locked: false }, true, NOW);
    expect(state).toEqual({ phoneLast4: "1234", phoneVerified: true, linkCode: null, pinSet: true, pinLocked: false });
    expect(isPhoneLinked(state)).toBe(true);
    expect(JSON.stringify(state)).not.toContain("5555");
  });

  test("a phone that is not verified is not linked", () => {
    const state = mapPhoneState({ phone: PHONE, phone_verified_at: null }, false, NOW);
    expect(state.phoneLast4).toBe("1234");
    expect(state.phoneVerified).toBe(false);
    expect(isPhoneLinked(state)).toBe(false);
  });

  test("a pending code is shown only while it has not expired (an expired or unreadable one is hidden)", () => {
    const code = { phone_link_code: "046213" };
    expect(mapPhoneState({ ...code, phone_link_expires_at: future }, false, NOW).linkCode).toEqual({ code: "046213", expiresAt: NOW + 5 * 60_000 });
    expect(mapPhoneState({ ...code, phone_link_expires_at: new Date(NOW - 1).toISOString() }, false, NOW).linkCode).toBeNull();
    expect(mapPhoneState({ ...code, phone_link_expires_at: new Date(NOW).toISOString() }, false, NOW).linkCode).toBeNull();
    expect(mapPhoneState({ ...code, phone_link_expires_at: null }, false, NOW).linkCode).toBeNull();
    expect(mapPhoneState({ ...code, phone_link_expires_at: "soon" }, false, NOW).linkCode).toBeNull();
    expect(mapPhoneState({ phone_link_code: null, phone_link_expires_at: future }, false, NOW).linkCode).toBeNull();
    for (const bad of ["12345", "1234567", "12345a", " 12345", 123456, "<b>12</b>"]) {
      expect(mapPhoneState({ phone_link_code: bad, phone_link_expires_at: future }, false, NOW).linkCode).toBeNull();
    }
  });

  test("locked only when pin_locked is exactly true", () => {
    expect(mapPhoneState({ pin_locked: true }, true, NOW).pinLocked).toBe(true);
    for (const v of [false, null, undefined, "true", 1]) expect(mapPhoneState({ pin_locked: v }, true, NOW).pinLocked).toBe(false);
  });
});

describe("getState", () => {
  test("two reads of the user's own row with the user's token; neither selects pin_hash; no user id in either URL", async () => {
    row = { user_id: ME, phone: PHONE, phone_verified_at: "2026-11-01T10:00:00Z", pin_hash: HASH, pin_fail_count: 3, pin_locked: false };
    const state = await api().getState();
    expect(state).toEqual({ phoneLast4: "1234", phoneVerified: true, linkCode: null, pinSet: true, pinLocked: false });

    const reads = settingsGets();
    expect(reads).toHaveLength(2);
    for (const read of reads) {
      expect(read.method).toBe("GET");
      expect(read.headers.apikey).toBe("fake-anon-key");
      expect(read.headers.Authorization).toBe("Bearer token-1");
      expect(read.url.origin + read.url.pathname).toBe(`${BASE}/rest/v1/user_settings`);
      expect(read.url.searchParams.get("select")).not.toContain("pin_hash");
      expect(read.url.search).not.toContain(ME);
    }
    const main = reads.find((c) => c.url.searchParams.get("select") !== "user_id")!;
    expect(main.url.searchParams.get("select")).toBe("phone,phone_verified_at,phone_link_code,phone_link_expires_at,pin_locked");
    expect(main.url.searchParams.get("limit")).toBe("1");
    const pinAsk = reads.find((c) => c.url.searchParams.get("select") === "user_id")!;
    expect(pinAsk.url.searchParams.get("pin_hash")).toBe("not.is.null");
    // nothing of the hash, the raw number or the failure count reaches the result
    const out = JSON.stringify(state);
    for (const secret of [HASH, "00112233", PHONE, "5555", "pin_fail_count"]) expect(out).not.toContain(secret);
  });

  test("no row at all: the defaults, PIN not set", async () => {
    expect(await api().getState()).toEqual({ phoneLast4: null, phoneVerified: false, linkCode: null, pinSet: false, pinLocked: false });
  });

  test("a row with a null pin_hash: PIN not set; a row with a hash: set", async () => {
    row = { user_id: ME, pin_hash: null };
    expect((await api().getState()).pinSet).toBe(false);
    row = { user_id: ME, pin_hash: HASH };
    expect((await api().getState()).pinSet).toBe(true);
  });

  test("a code that is still valid is returned with its expiry; an expired one is hidden", async () => {
    row = { user_id: ME, phone_link_code: "046213", phone_link_expires_at: new Date(NOW + 9 * 60_000).toISOString() };
    expect((await api().getState()).linkCode).toEqual({ code: "046213", expiresAt: NOW + 9 * 60_000 });
    setSystemTime(new Date(NOW + 9 * 60_000 + 1));
    expect((await api().getState()).linkCode).toBeNull();
  });

  test("a locked PIN is reported", async () => {
    row = { user_id: ME, pin_hash: HASH, pin_locked: true, pin_fail_count: 10 };
    expect(await api().getState()).toMatchObject({ pinSet: true, pinLocked: true });
  });

  test("the abort signal reaches both reads", async () => {
    const controller = new AbortController();
    await api().getState(controller.signal);
    expect(settingsGets()).toHaveLength(2);
    for (const c of settingsGets()) expect(c.signal).toBe(controller.signal);
  });

  test("typed errors: 401 (token cannot be renewed) unauthorized, 403 forbidden, 429 rate_limited, 500 server, offline network", async () => {
    const cases: [number, BbffDataErrorKind][] = [[401, "unauthorized"], [403, "forbidden"], [429, "rate_limited"], [500, "server"], [503, "server"]];
    for (const [status, kind] of cases) {
      handler = (call) => (call.url.pathname === "/rest/v1/user_settings" ? json({ message: "x" }, status) : undefined);
      expect((await rejection(api().getState())).kind).toBe(kind);
    }
    handler = () => {
      throw new TypeError("offline");
    };
    expect((await rejection(api().getState())).kind).toBe("network");
    expect((await rejection(api(null).getState())).kind).toBe("unauthorized");
  });

  test("not configured: no request is sent", async () => {
    const unconfigured = createBbffPhoneApi({ tokenProvider: provider(), config: { supabaseUrl: "", supabaseAnonKey: "" } });
    expect((await rejection(unconfigured.getState())).kind).toBe("not_configured");
    expect(calls).toHaveLength(0);
  });
});

describe("the Edge Function calls", () => {
  const fn = () => fnCalls()[0]!;

  test("requestLinkCode: POST /functions/v1/bbff-phone with the user's bearer token and the action only", async () => {
    handler = () => json({ code: "046213", expiresAt: NOW + 600_000 });
    expect(await api().requestLinkCode()).toEqual({ code: "046213", expiresAt: NOW + 600_000 });
    expect(fnCalls()).toHaveLength(1);
    expect(fn().method).toBe("POST");
    expect(fn().url.href).toBe(`${BASE}/functions/v1/bbff-phone`);
    expect(fn().headers.Authorization).toBe("Bearer token-1");
    expect(fn().headers.apikey).toBe("fake-anon-key");
    expect(JSON.parse(fn().body!)).toEqual({ action: "link_code" });
  });

  test("requestLinkCode rejects an answer without a six-digit code or a numeric expiry", async () => {
    for (const body of [{}, null, "046213", { code: "04621", expiresAt: 1 }, { code: 46213, expiresAt: 1 }, { code: "046213" }, { code: "046213", expiresAt: "1" }, { code: "046213", expiresAt: null }]) {
      handler = () => json(body);
      expect((await rejection(api().requestLinkCode())).kind).toBe("server");
    }
  });

  test("unlink: POST {action:'unlink'}; resolves on {ok:true}, server error on anything else", async () => {
    handler = () => json({ ok: true });
    await api().unlink();
    expect(JSON.parse(fn().body!)).toEqual({ action: "unlink" });
    expect(fn().headers.Authorization).toBe("Bearer token-1");
    for (const body of [{}, { ok: false }, { ok: "true" }, null]) {
      handler = () => json(body);
      expect((await rejection(api().unlink())).kind).toBe("server");
    }
  });

  test("setPin: POST {action:'set_pin', pin} with the bearer token; the PIN is in the body only", async () => {
    handler = () => json({ ok: true });
    await api().setPin("481926");
    expect(fnCalls()).toHaveLength(1);
    expect(fn().method).toBe("POST");
    expect(fn().url.href).toBe(`${BASE}/functions/v1/bbff-phone`);
    expect(JSON.parse(fn().body!)).toEqual({ action: "set_pin", pin: "481926" });
    expect(fn().headers.Authorization).toBe("Bearer token-1");
    expect(fn().url.href + JSON.stringify(fn().headers)).not.toContain("481926");
  });

  test("setPin validates first: a bad PIN sends nothing and the error never contains it", async () => {
    for (const pin of ["123", "1234567", "abcd", "12a4", "", " 1234", "12 34", "１２３４", 1234 as unknown as string, null as unknown as string]) {
      const error = await rejection(api().setPin(pin));
      expect(error.kind).toBe("bad_request");
      expect(`${error.message} ${error.name} ${error.stack}`).not.toContain("1234");
      expect(`${error.message}`).not.toContain("abcd");
    }
    expect(calls).toHaveLength(0);
  });

  test("setPin: server answers map to typed errors (400 bad_request, 401 unauthorized, 429 rate_limited, 5xx server), none contains the PIN", async () => {
    const cases: [number, BbffDataErrorKind][] = [[400, "bad_request"], [401, "unauthorized"], [403, "forbidden"], [429, "rate_limited"], [500, "server"], [502, "server"], [503, "server"]];
    for (const [status, kind] of cases) {
      handler = () => json({ error: "x", message: "echo 481926" }, status);
      const error = await rejection(api().setPin("481926"));
      expect(error.kind).toBe(kind);
      expect(error.status).toBe(status);
      expect(`${error.message} ${error.stack}`).not.toContain("481926");
    }
    handler = () => json({ ok: false });
    expect((await rejection(api().setPin("481926"))).kind).toBe("server");
    handler = () => {
      throw new TypeError("offline");
    };
    expect((await rejection(api().setPin("481926"))).kind).toBe("network");
  });

  test("a function call never touches the table, and the table is only ever read (GET)", async () => {
    handler = () => json({ ok: true });
    await api().unlink();
    await api().setPin("1234");
    expect(settingsGets()).toHaveLength(0);
    row = { user_id: ME };
    handler = null;
    await api().getState();
    expect(calls.filter((c) => c.url.pathname === "/rest/v1/user_settings").every((c) => c.method === "GET")).toBe(true);
  });
});

describe("error keys and privacy", () => {
  test("phoneErrorKey maps every data error kind to a short English message", () => {
    const kinds: BbffDataErrorKind[] = ["unauthorized", "forbidden", "not_found", "rate_limited", "server", "network", "bad_request", "not_configured"];
    for (const kind of kinds) {
      const key = phoneErrorKey(new BbffDataError(kind));
      expect(key).toBe(`bbff_feature.phone.error_${kind}`);
      expect(t(key)).not.toBe(key);
      expect(t(key).length).toBeLessThan(80);
    }
    expect(phoneErrorKey(new Error("boom"))).toBe("bbff_feature.phone.error_server");
    expect(phoneErrorKey("x")).toBe("bbff_feature.phone.error_server");
    expect(t("bbff_feature.phone.error_rate_limited")).toContain("Too many");
  });

  test("nothing is logged while reading, requesting a code, unlinking and setting a PIN", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m));
    try {
      row = { user_id: ME, phone: PHONE, phone_verified_at: "2026-11-01T10:00:00Z", pin_hash: HASH };
      await api().getState();
      handler = () => json({ code: "046213", expiresAt: NOW + 600_000 });
      await api().requestLinkCode();
      handler = () => json({ ok: true });
      await api().unlink();
      await api().setPin("481926");
      handler = () => json({}, 500);
      await rejection(api().setPin("481926"));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test("source: the lib and the screen never log, never write the table, never keep anything in browser storage", () => {
    const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
    const files = [
      read("../src/app/lib/bbff-phone.ts"),
      read("../src/react-app/domains/bbff-phone/use-bbff-phone.ts"),
      read("../src/react-app/domains/bbff-phone/bbff-phone-settings.tsx"),
    ];
    for (const source of files) {
      expect(source).not.toMatch(/console\./);
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|toast/);
      expect(source).not.toMatch(/service_role/i);
    }
    // all writes go through the Edge Function: the lib never calls the table-writing methods
    expect(files[0]).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/);
    expect(files[0]).toContain("callFunction");
    // the hash column is only ever named as a filter, never in a select list
    expect(files[0].match(/pin_hash/g)!.length).toBeGreaterThan(0);
    expect(files[0]).not.toMatch(/columns:\s*[`"'][^`"']*pin_hash/);
    expect(files[1] + files[2]).not.toContain("pin_hash");
  });
});
