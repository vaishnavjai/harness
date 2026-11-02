import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { BbffDataError, type BbffDataErrorKind } from "../src/app/lib/bbff-data";
import { createAccessTokenProvider, type AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import {
  CALL_AUDIO_MAX_BYTES,
  CALL_LIST_LIMIT,
  BbffCallTooLargeError,
  callErrorKey,
  createBbffCallsApi,
  describeEndedReason,
  encodeRecordingPath,
  formatCallDuration,
  mapCallRow,
  type BbffCall,
} from "../src/app/lib/bbff-calls";
import { t } from "../src/i18n";

// The real data client and the real token provider; only fetch (the network) and the session store are fake.

const BASE = "https://fake-project.supabase.test";
const CONFIG = { supabaseUrl: BASE, supabaseAnonKey: "fake-anon-key" };
const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PATH = `${ME}/2026-11-01/call 1.wav`;
const BYTES = new Uint8Array([82, 73, 70, 70, 1, 2, 3]);

type Call = { url: URL; method: string; headers: Record<string, string>; body?: string };

let calls: Call[] = [];
let handler: (call: Call) => Response | Promise<Response> = () => new Response("{}", { status: 404 });
const originalFetch = globalThis.fetch;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function audio(extra?: Record<string, string>) {
  return new Response(BYTES, { status: 200, headers: { "Content-Type": "audio/wav", ...extra } });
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
  const tokenProvider = provider(initial);
  return { calls: createBbffCallsApi({ tokenProvider, config: CONFIG }), tokenProvider };
}

function record(id: string, extra?: Record<string, unknown>) {
  return {
    id,
    storage_path: `${ME}/${id}.wav`,
    duration_sec: 125,
    ended_reason: "customer-ended-call",
    transcript: "hello",
    created_at: "2026-11-01T12:00:00Z",
    ...extra,
  };
}

function ref(storagePath: string | null, id = "call-1"): Pick<BbffCall, "id" | "storagePath"> {
  return { id, storagePath };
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

beforeEach(() => {
  calls = [];
  handler = () => new Response("{}", { status: 404 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: new URL(String(input)),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("mapCallRow", () => {
  test("maps a database row", () => {
    expect(mapCallRow({ ...record(" c-1 "), user_id: "u", chat_id: "c", vapi_call_id: "v" })).toEqual({
      id: "c-1",
      createdAt: Date.parse("2026-11-01T12:00:00Z"),
      durationSec: 125,
      endedReason: "customer-ended-call",
      transcript: "hello",
      hasAudio: true,
      storagePath: `${ME}/ c-1 .wav`,
    });
  });

  test("optional columns that are null, empty or odd become null / false", () => {
    expect(
      mapCallRow({ id: "c", created_at: "2026-11-01 12:00:00+00", storage_path: "  ", duration_sec: -3, ended_reason: " ", transcript: "  \n" }),
    ).toEqual({
      id: "c",
      createdAt: Date.parse("2026-11-01T12:00:00Z"),
      durationSec: null,
      endedReason: null,
      transcript: null,
      hasAudio: false,
      storagePath: null,
    });
    expect(mapCallRow({ id: "c", created_at: "2026-11-01T12:00:00Z", storage_path: null, duration_sec: "12" })).toMatchObject({
      hasAudio: false,
      durationSec: null,
    });
    expect(mapCallRow({ id: "c", created_at: "2026-11-01T12:00:00Z", duration_sec: 0 })?.durationSec).toBe(0);
  });

  test("a row without an id or a readable created_at is dropped", () => {
    expect(mapCallRow(null)).toBeNull();
    expect(mapCallRow("row")).toBeNull();
    expect(mapCallRow({ created_at: "2026-11-01T12:00:00Z" })).toBeNull();
    expect(mapCallRow({ id: "  ", created_at: "2026-11-01T12:00:00Z" })).toBeNull();
    expect(mapCallRow({ id: "c" })).toBeNull();
    expect(mapCallRow({ id: "c", created_at: "yesterday" })).toBeNull();
  });
});

describe("formatCallDuration", () => {
  test("m:ss under an hour, h:mm:ss from an hour on, -- when unknown", () => {
    const cases: [number | null | undefined, string][] = [
      [0, "0:00"],
      [5, "0:05"],
      [59.9, "0:59"],
      [65, "1:05"],
      [600, "10:00"],
      [3599, "59:59"],
      [3600, "1:00:00"],
      [3725, "1:02:05"],
      [36_000, "10:00:00"],
      [null, "--"],
      [undefined, "--"],
      [Number.NaN, "--"],
      [Number.POSITIVE_INFINITY, "--"],
      [-1, "--"],
    ];
    for (const [input, expected] of cases) expect(formatCallDuration(input)).toBe(expected);
  });
});

describe("describeEndedReason", () => {
  const known = [
    "customer-ended-call",
    "assistant-ended-call",
    "voicemail",
    "customer-did-not-answer",
    "customer-busy",
    "silence-timed-out",
    "exceeded-max-duration",
  ];

  test("each known telephony value has its own i18n key with a real English string", () => {
    for (const reason of known) {
      const { key, params } = describeEndedReason(reason);
      expect(key).toBe(`bbff_feature.calls.reason_${reason.replace(/-/g, "_")}`);
      expect(params).toBeUndefined();
      expect(t(key)).not.toBe(key);
    }
    expect(describeEndedReason(" Customer-Busy ").key).toBe("bbff_feature.calls.reason_customer_busy");
    expect(new Set(known.map((r) => t(describeEndedReason(r).key))).size).toBe(known.length);
  });

  test("anything else shows the raw value with dashes turned into spaces; nothing known reads as unknown", () => {
    const other = describeEndedReason("pipeline-error-llm-failed");
    expect(other).toEqual({ key: "bbff_feature.calls.reason_other", params: { reason: "pipeline error llm failed" } });
    expect(t(other.key, other.params)).toBe("Ended: pipeline error llm failed");
    expect(describeEndedReason("x".repeat(500)).params?.reason).toHaveLength(80);
    for (const empty of [null, undefined, "", "   "]) {
      expect(describeEndedReason(empty)).toEqual({ key: "bbff_feature.calls.reason_unknown" });
    }
    expect(t("bbff_feature.calls.reason_unknown")).toBe("Unknown");
  });
});

describe("callErrorKey", () => {
  test("every error kind, and the too-large error, has a real English message", () => {
    const kinds: BbffDataErrorKind[] = ["unauthorized", "forbidden", "not_found", "rate_limited", "server", "network", "bad_request", "not_configured"];
    for (const kind of kinds) {
      const key = callErrorKey(new BbffDataError(kind));
      expect(key).toBe(`bbff_feature.calls.error_${kind}`);
      expect(t(key)).not.toBe(key);
    }
    const tooLarge = callErrorKey(new BbffCallTooLargeError());
    expect(t(tooLarge)).not.toBe(tooLarge);
    expect(callErrorKey(new Error("boom"))).toBe("bbff_feature.calls.error_server");
  });
});

describe("list", () => {
  test("asks for the call columns only, newest first, 100 rows, from the RLS-scoped table, with the user's own token", async () => {
    handler = () => json([]);
    await api().calls.list();

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.method).toBe("GET");
    expect(call!.url.origin + call!.url.pathname).toBe(`${BASE}/rest/v1/call_recordings`);
    expect(call!.url.searchParams.get("select")).toBe("id,storage_path,duration_sec,ended_reason,transcript,created_at");
    expect(call!.url.searchParams.get("order")).toBe("created_at.desc");
    expect(call!.url.searchParams.get("limit")).toBe(String(CALL_LIST_LIMIT));
    expect(CALL_LIST_LIMIT).toBe(100);
    // No filter of any kind: row-level security decides whose rows come back.
    expect([...call!.url.searchParams.keys()].sort()).toEqual(["limit", "order", "select"]);
    expect(call!.headers.Authorization).toBe("Bearer token-1");
    expect(call!.headers.apikey).toBe("fake-anon-key");
    expect(call!.headers.Authorization).not.toContain("fake-anon-key");
  });

  test("maps rows, drops unreadable ones and returns the newest call first even if the server did not", async () => {
    handler = () =>
      json([
        record("old", { created_at: "2026-10-01T08:00:00Z" }),
        { storage_path: `${ME}/x.wav`, created_at: "2026-11-02T08:00:00Z" },
        record("new", { created_at: "2026-11-03T08:00:00Z", storage_path: null }),
        record("mid", { created_at: "2026-10-15T08:00:00Z", duration_sec: null, ended_reason: null, transcript: null }),
      ]);
    const list = await api().calls.list();
    expect(list.map((c) => c.id)).toEqual(["new", "mid", "old"]);
    expect(list.map((c) => c.hasAudio)).toEqual([false, true, true]);
    expect(list[1]).toMatchObject({ durationSec: null, endedReason: null, transcript: null });
  });

  test("an empty table is an empty list, not an error", async () => {
    handler = () => json([]);
    expect(await api().calls.list()).toEqual([]);
  });

  test("not signed in: nothing is sent and the error is unauthorized", async () => {
    const error = await rejection(api(null).calls.list());
    expect(error.kind).toBe("unauthorized");
    expect(calls).toHaveLength(0);
  });
});

describe("path rules", () => {
  const rejected: [string, unknown][] = [
    ["empty", ""],
    ["not a string", 42],
    ["a leading slash", `/${PATH}`],
    ["a backslash", `${ME}\\call.wav`],
    ["a backslash in a later segment", `${ME}/a\\b.wav`],
    ["an empty segment", `${ME}//call.wav`],
    ["a trailing slash", `${ME}/call/`],
    ["a dot segment", `${ME}/./call.wav`],
    ["a dot-dot segment", `${ME}/../${OTHER}/call.wav`],
    ["a leading dot-dot", `../${ME}/call.wav`],
    ["a URL", `https://evil.test/${ME}/call.wav`],
    ["only one segment (no folder)", ME],
    ["a lone surrogate", `${ME}/\uD800.wav`],
  ];

  test("every rejected shape is a bad_request, and no request is sent", async () => {
    const { calls: callsApi } = api();
    for (const [label, path] of rejected) {
      expect(() => encodeRecordingPath(path), label).toThrow(BbffDataError);
      const error = await rejection(callsApi.fetchAudio(ref(path as string)));
      // A blank path means "no recording" (a mapped row never has one); every other bad shape is bad_request.
      expect(error.kind, label).toBe(path === "" ? "not_found" : "bad_request");
    }
    expect(calls).toHaveLength(0);
  });

  test("each segment is percent-encoded, so ?, #, %, spaces and non-ASCII stay inside the path", async () => {
    handler = () => audio();
    const path = `${ME}/a?b#c%2e%2e d/é.wav`;
    await api().calls.fetchAudio(ref(path));
    const [call] = calls;
    expect(call!.url.search).toBe("");
    expect(call!.url.hash).toBe("");
    expect(call!.url.pathname).toBe(`/storage/v1/object/authenticated/call-recordings/${ME}/a%3Fb%23c%252e%252e%20d/%C3%A9.wav`);
    expect(encodeRecordingPath(path).segments).toEqual([ME, "a?b#c%2e%2e d", "é.wav"]);
  });
});

describe("fetchAudio", () => {
  test("downloads the object with the user's token and the anon key as apikey, and returns its bytes as a Blob", async () => {
    handler = () => audio();
    const blob = await api().calls.fetchAudio(ref(PATH));

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.method).toBe("GET");
    expect(call!.url.origin).toBe(BASE);
    expect(call!.url.pathname).toBe(`/storage/v1/object/authenticated/call-recordings/${ME}/2026-11-01/call%201.wav`);
    expect(call!.headers.Authorization).toBe("Bearer token-1");
    expect(call!.headers.apikey).toBe("fake-anon-key");
    expect(blob).toBeInstanceOf(Blob);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(BYTES);
  });

  test("given only an id, it reads that row's storage_path first (an id filter on the RLS-scoped table), then downloads", async () => {
    handler = (call) => (call.url.pathname === "/rest/v1/call_recordings" ? json([{ id: "call-9", storage_path: PATH }]) : audio());
    await api().calls.fetchAudio("call-9");

    expect(calls.map((c) => c.url.pathname)).toEqual([
      "/rest/v1/call_recordings",
      `/storage/v1/object/authenticated/call-recordings/${ME}/2026-11-01/call%201.wav`,
    ]);
    expect(calls[0]!.url.searchParams.get("id")).toBe("eq.call-9");
    expect(calls[0]!.url.searchParams.get("select")).toBe("id,storage_path");
  });

  test("a call with no recording, an id with no row, or a blank id never reaches the storage", async () => {
    handler = (call) => (call.url.pathname === "/rest/v1/call_recordings" ? json([]) : audio());
    const { calls: callsApi } = api();
    expect((await rejection(callsApi.fetchAudio(ref(null)))).kind).toBe("not_found");
    expect(calls).toHaveLength(0);
    expect((await rejection(callsApi.fetchAudio("missing"))).kind).toBe("not_found");
    expect((await rejection(callsApi.fetchAudio("  "))).kind).toBe("bad_request");
    expect(calls.every((c) => c.url.pathname === "/rest/v1/call_recordings")).toBe(true);
    expect(calls).toHaveLength(1);

    handler = () => json([{ id: "call-9", storage_path: null }]);
    expect((await rejection(callsApi.fetchAudio("call-9"))).kind).toBe("not_found");
  });

  test("a path whose first folder is not the signed-in user is refused before any download, with a clear message", async () => {
    handler = () => audio();
    const { calls: callsApi, tokenProvider } = api();
    const error = await rejection(callsApi.fetchAudio(ref(`${OTHER}/call.wav`)));
    expect(error.kind).toBe("bad_request");
    expect(error.message).toBe("This recording does not belong to the signed-in user.");
    expect(error.message).not.toContain(OTHER);
    expect(calls).toHaveLength(0);

    // The check follows the signed-in user: after switching users the same path is the new user's own.
    await tokenProvider.setSession(session(OTHER, 2));
    await callsApi.fetchAudio(ref(`${OTHER}/call.wav`));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.Authorization).toBe("Bearer token-2");
    expect((await rejection(callsApi.fetchAudio(ref(PATH)))).kind).toBe("bad_request");
    expect(calls).toHaveLength(1);
  });

  test("not signed in: unauthorized, nothing is sent", async () => {
    const error = await rejection(api(null).calls.fetchAudio(ref(PATH)));
    expect(error.kind).toBe("unauthorized");
    expect(calls).toHaveLength(0);
  });

  test("a 401 refreshes the session once and retries with the new token", async () => {
    handler = (call) => {
      if (call.url.pathname === "/auth/v1/token") {
        return json({ access_token: "token-2", refresh_token: "refresh-2", expires_in: 3600, user: { id: ME, email: "me@example.test" } });
      }
      return call.headers.Authorization === "Bearer token-1" ? new Response("expired", { status: 401 }) : audio();
    };
    const { calls: callsApi, tokenProvider } = api();
    const blob = await callsApi.fetchAudio(ref(PATH));

    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(BYTES);
    expect(calls.map((c) => [c.method, c.url.pathname, c.headers.Authorization])).toEqual([
      ["GET", `/storage/v1/object/authenticated/call-recordings/${ME}/2026-11-01/call%201.wav`, "Bearer token-1"],
      ["POST", "/auth/v1/token", undefined],
      ["GET", `/storage/v1/object/authenticated/call-recordings/${ME}/2026-11-01/call%201.wav`, "Bearer token-2"],
    ]);
    expect(calls[1]!.url.searchParams.get("grant_type")).toBe("refresh_token");
    expect(JSON.parse(calls[1]!.body!)).toEqual({ refresh_token: "refresh-1" });
    expect(await tokenProvider.getToken()).toBe("token-2");
  });

  test("a second 401 after the refresh is unauthorized and does not loop; a refresh that fails is unauthorized too", async () => {
    handler = (call) =>
      call.url.pathname === "/auth/v1/token"
        ? json({ access_token: "token-2", refresh_token: "refresh-2", expires_in: 3600 })
        : new Response("expired", { status: 401 });
    const error = await rejection(api().calls.fetchAudio(ref(PATH)));
    expect(error.kind).toBe("unauthorized");
    expect(error.status).toBe(401);
    expect(calls.filter((c) => c.url.pathname === "/auth/v1/token")).toHaveLength(1);
    expect(calls.filter((c) => c.url.pathname.startsWith("/storage/"))).toHaveLength(2);

    calls = [];
    handler = (call) => (call.url.pathname === "/auth/v1/token" ? new Response("{}", { status: 400 }) : new Response("expired", { status: 401 }));
    expect((await rejection(api().calls.fetchAudio(ref(PATH)))).kind).toBe("unauthorized");
    expect(calls.filter((c) => c.url.pathname.startsWith("/storage/"))).toHaveLength(1);
  });

  test("the size cap: a Content-Length above 100 MB is refused without reading the body; exactly 100 MB is allowed", async () => {
    expect(CALL_AUDIO_MAX_BYTES).toBe(100 * 1024 * 1024);
    let cancelled = false;
    handler = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(4));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200, headers: { "content-length": String(CALL_AUDIO_MAX_BYTES + 1) } },
      );
    const error = await rejection(api().calls.fetchAudio(ref(PATH)));
    expect(error).toBeInstanceOf(BbffCallTooLargeError);
    expect(error.kind).toBe("bad_request");
    expect(error.message).toBe("recording too large to play here");
    expect(cancelled).toBe(true);

    handler = () => audio({ "content-length": String(CALL_AUDIO_MAX_BYTES) });
    expect((await api().calls.fetchAudio(ref(PATH))).size).toBe(BYTES.length);
    handler = () => audio({ "content-length": "unknown" });
    expect((await api().calls.fetchAudio(ref(PATH))).size).toBe(BYTES.length);
  });

  test("without a Content-Length, a body that turns out too big is refused after it arrives", async () => {
    handler = () => ({ ok: true, status: 200, headers: new Headers(), body: null, blob: async () => ({ size: CALL_AUDIO_MAX_BYTES + 1 }) }) as unknown as Response;
    expect(await rejection(api().calls.fetchAudio(ref(PATH)))).toBeInstanceOf(BbffCallTooLargeError);
  });

  test("a body that fails halfway is a network error", async () => {
    handler = () => ({ ok: true, status: 200, headers: new Headers(), body: null, blob: async () => Promise.reject(new TypeError("reset")) }) as unknown as Response;
    expect((await rejection(api().calls.fetchAudio(ref(PATH)))).kind).toBe("network");
  });

  test("HTTP statuses map to the data error kinds, for the download and for the list", async () => {
    const cases: [number, BbffDataErrorKind][] = [
      [403, "forbidden"],
      [404, "not_found"],
      [429, "rate_limited"],
      [500, "server"],
      [503, "server"],
      [400, "bad_request"],
      [416, "bad_request"],
    ];
    for (const [status, kind] of cases) {
      handler = () => new Response("nope", { status });
      const fromDownload = await rejection(api().calls.fetchAudio(ref(PATH)));
      const fromList = await rejection(api().calls.list());
      expect([status, fromDownload.kind, fromDownload.status]).toEqual([status, kind, status]);
      expect([status, fromList.kind]).toEqual([status, kind]);
    }
  });

  test("a network failure (fetch throws) is a network error", async () => {
    handler = () => {
      throw new TypeError("offline");
    };
    expect((await rejection(api().calls.fetchAudio(ref(PATH)))).kind).toBe("network");
    expect((await rejection(api().calls.list())).kind).toBe("network");
  });

  test("an aborted download is a network error and the signal reaches fetch", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      throw new DOMException("aborted", "AbortError");
    }) as typeof fetch;
    controller.abort();
    expect((await rejection(api().calls.fetchAudio(ref(PATH), controller.signal))).kind).toBe("network");
    expect(seen).toBe(controller.signal);
  });

  test("it never logs, and no error message carries the path, the transcript or a token", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name).mockImplementation(() => {}));
    try {
      const messages: string[] = [];
      for (const status of [401, 403, 404, 500]) {
        handler = () => new Response(`${PATH} secret transcript token-1`, { status });
        const error = await rejection(api().calls.fetchAudio(ref(PATH)));
        messages.push(error.message);
      }
      messages.push((await rejection(api().calls.fetchAudio(ref(`${OTHER}/x.wav`)))).message);
      messages.push((await rejection(api().calls.fetchAudio(ref(`${ME}/../x.wav`)))).message);
      handler = () => json([record("c", { transcript: "private words" })]);
      await api().calls.list();
      for (const message of messages) {
        expect(message).not.toContain("call 1");
        expect(message).not.toContain("token-");
        expect(message).not.toContain(ME);
      }
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
