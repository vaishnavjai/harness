import { describe, expect, test } from "bun:test";

import { BbffDataError, type BbffDataErrorKind } from "../src/app/lib/bbff-data";
import { createAccessTokenProvider } from "../src/app/lib/bbff-session";
import {
  BbffVoiceError,
  createBbffVoiceApi,
  TTS_MAX_CHARACTERS,
  voiceErrorKey,
  type BbffVoiceReason,
} from "../src/app/lib/bbff-voice-api";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";
import { BASE, CONFIG, json, wav } from "./bbff-voice-fakes";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal };

function fakeFetch(replies: Array<Response | Error>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
      signal: init?.signal ?? undefined,
    });
    const next = replies.shift() ?? new Response("{}", { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { impl, calls };
}

const FIRST: SupabaseSession = { accessToken: "user-token-1", refreshToken: "refresh-1", expiresAt: 4_000_000_000 };
const SECOND: SupabaseSession = { accessToken: "user-token-2", refreshToken: "refresh-2", expiresAt: 4_000_000_100 };

/** The real token provider (reading a fake stored session) and the real data client path, with a fake fetch. */
function voice(replies: Array<Response | Error>, signedIn = true) {
  const fetchMock = fakeFetch(replies);
  let stored: SupabaseSession | null = signedIn ? FIRST : null;
  let refreshCalls = 0;
  const tokenProvider = createAccessTokenProvider({
    readSession: async () => stored,
    storeSession: async (next) => {
      stored = next;
    },
    clearSession: async () => {
      stored = null;
    },
    config: CONFIG,
  });
  const api = createBbffVoiceApi({
    fetchImpl: fetchMock.impl,
    tokenProvider,
    config: CONFIG,
    refresh: async () => {
      refreshCalls++;
      return SECOND;
    },
  });
  return { api, calls: fetchMock.calls, refreshCalls: () => refreshCalls };
}

async function rejection(promise: Promise<unknown>): Promise<BbffVoiceError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BbffDataError);
    return error as BbffVoiceError;
  }
  throw new Error("expected the call to reject");
}

describe("bbff voice api: requests", () => {
  test("the token request is a bodyless POST with the user's token as bearer and the anon key as apikey", async () => {
    const { api, calls } = voice([json({ token: "fake-grant-token", expiresAt: 1_800_000_030_000 })]);
    expect(await api.fetchSttToken()).toEqual({ token: "fake-grant-token", expiresAt: 1_800_000_030_000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${BASE}/functions/v1/bbff-stt-token`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.body).toBeUndefined();
    expect(calls[0]!.headers.Authorization).toBe("Bearer user-token-1");
    expect(calls[0]!.headers.apikey).toBe("fake-anon-key");
  });

  test("the speech request posts {text} with the same headers and returns the audio bytes", async () => {
    const { api, calls } = voice([wav(7)]);
    const audio = await api.synthesizeSpeech("Hello there.");
    expect(new Uint8Array(audio)[0]).toBe(7);
    expect(calls[0]!.url).toBe(`${BASE}/functions/v1/bbff-tts`);
    expect(calls[0]!.method).toBe("POST");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ text: "Hello there." });
    expect(calls[0]!.headers.Authorization).toBe("Bearer user-token-1");
    expect(calls[0]!.headers.apikey).toBe("fake-anon-key");
  });

  test("the abort signal reaches fetch", async () => {
    const { api, calls } = voice([json({ token: "t", expiresAt: 1 })]);
    const controller = new AbortController();
    await api.fetchSttToken(controller.signal);
    expect(calls[0]!.signal).toBe(controller.signal);
  });

  test("text of 1 to 600 characters is sent; empty or longer text is refused before any request", async () => {
    const { api, calls } = voice([wav(1), wav(2)]);
    await api.synthesizeSpeech("x");
    await api.synthesizeSpeech("y".repeat(TTS_MAX_CHARACTERS));
    expect(calls).toHaveLength(2);

    const tooLong = await rejection(api.synthesizeSpeech("z".repeat(TTS_MAX_CHARACTERS + 1)));
    expect(tooLong.kind).toBe("bad_request");
    const empty = await rejection(api.synthesizeSpeech(""));
    expect(empty.kind).toBe("bad_request");
    expect(calls).toHaveLength(2);
  });

  test("not signed in: unauthorized, and nothing is sent", async () => {
    const { api, calls } = voice([], false);
    expect((await rejection(api.fetchSttToken())).kind).toBe("unauthorized");
    expect((await rejection(api.synthesizeSpeech("Hi."))).kind).toBe("unauthorized");
    expect(calls).toHaveLength(0);
  });
});

describe("bbff voice api: one forced refresh on 401", () => {
  test("a 401 refreshes the token once and repeats the request with the new token", async () => {
    const { api, calls, refreshCalls } = voice([json({ error: "unauthorized" }, 401), json({ token: "fake-grant-token", expiresAt: 5 })]);
    expect((await api.fetchSttToken()).token).toBe("fake-grant-token");
    expect(refreshCalls()).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers.Authorization).toBe("Bearer user-token-1");
    expect(calls[1]!.headers.Authorization).toBe("Bearer user-token-2");
  });

  test("a second 401 is final: unauthorized, one refresh, two requests, no loop", async () => {
    const { api, calls, refreshCalls } = voice([json({ error: "unauthorized" }, 401), json({ error: "unauthorized" }, 401), wav(1)]);
    const error = await rejection(api.synthesizeSpeech("Hello."));
    expect(error.kind).toBe("unauthorized");
    expect(error.status).toBe(401);
    expect(refreshCalls()).toBe(1);
    expect(calls).toHaveLength(2);
  });
});

describe("bbff voice api: every server error maps to a kind and a voice reason", () => {
  type Row = {
    name: string;
    response: () => Response;
    kind: BbffDataErrorKind;
    reason?: BbffVoiceReason;
    retryAfterSeconds?: number;
  };
  const table: Row[] = [
    { name: "405 method_not_allowed", response: () => json({ error: "method_not_allowed", message: "Method not allowed" }, 405), kind: "bad_request" },
    { name: "413 payload_too_large", response: () => json({ error: "payload_too_large", message: "Payload too large" }, 413), kind: "bad_request" },
    { name: "400 bad_request", response: () => json({ error: "bad_request", message: "Bad Request" }, 400), kind: "bad_request" },
    {
      name: "429 rate_limited",
      response: () => json({ error: "rate_limited", message: "Too Many Requests" }, 429, { "Retry-After": "17" }),
      kind: "rate_limited",
      reason: "rate_limited",
      retryAfterSeconds: 17,
    },
    {
      name: "429 daily_limit_reached",
      response: () => json({ error: "daily_limit_reached", message: "Daily limit reached" }, 429, { "Retry-After": "3600" }),
      kind: "rate_limited",
      reason: "daily_limit",
      retryAfterSeconds: 3600,
    },
    { name: "429 without Retry-After", response: () => json({ error: "rate_limited", message: "x" }, 429), kind: "rate_limited", reason: "rate_limited" },
    {
      name: "429 with a Retry-After that is not a number",
      response: () => json({ error: "rate_limited", message: "x" }, 429, { "Retry-After": "soon" }),
      kind: "rate_limited",
      reason: "rate_limited",
    },
    { name: "503 voice_not_configured", response: () => json({ error: "voice_not_configured", message: "Voice not configured" }, 503), kind: "server", reason: "not_configured" },
    { name: "503 rate_limit_unavailable", response: () => json({ error: "rate_limit_unavailable", message: "Rate limit unavailable" }, 503), kind: "server", reason: "unavailable" },
    { name: "502 upstream_error", response: () => json({ error: "upstream_error", message: "Upstream error" }, 502), kind: "server", reason: "unavailable" },
    { name: "500 not_configured", response: () => json({ error: "not_configured", message: "Server not configured" }, 500), kind: "server", reason: "not_configured" },
    { name: "502 with a body that is not JSON", response: () => new Response("<html>bad gateway</html>", { status: 502 }), kind: "server", reason: "unavailable" },
  ];

  for (const row of table) {
    test(`${row.name}: token and speech calls`, async () => {
      const { api } = voice([row.response(), row.response()]);
      for (const call of [() => api.fetchSttToken(), () => api.synthesizeSpeech("Hello.")]) {
        const error = await rejection(call());
        expect(error.kind).toBe(row.kind);
        expect(error.reason).toBe(row.reason);
        expect(error.retryAfterSeconds).toBe(row.retryAfterSeconds);
      }
    });
  }

  test("a fetch that cannot be sent is a network error", async () => {
    const { api } = voice([new Error("offline"), new Error("offline")]);
    expect((await rejection(api.fetchSttToken())).kind).toBe("network");
    expect((await rejection(api.synthesizeSpeech("Hi."))).kind).toBe("network");
  });

  test("a 200 token answer that is malformed is an unavailable server error", async () => {
    const bad = [json({ token: "" , expiresAt: 5 }), json({ expiresAt: 5 }), json({ token: "t" }), new Response("not json", { status: 200 })];
    const { api } = voice(bad);
    for (let i = 0; i < bad.length; i++) {
      const error = await rejection(api.fetchSttToken());
      expect(error.kind).toBe("server");
      expect(error.reason).toBe("unavailable");
    }
  });

  test("an empty audio answer is an unavailable server error", async () => {
    const { api } = voice([new Response(new Uint8Array(0), { status: 200 })]);
    const error = await rejection(api.synthesizeSpeech("Hello."));
    expect(error.reason).toBe("unavailable");
  });

  test("an error never carries the response body or the spoken text", async () => {
    const { api } = voice([
      json({ error: "bad_request", message: "SECRET-BODY-TEXT spoken-text-9913" }, 400),
      json({ error: "upstream_error", message: "SECRET-BODY-TEXT spoken-text-9913" }, 502),
    ]);
    const first = await rejection(api.synthesizeSpeech("spoken-text-9913"));
    const second = await rejection(api.synthesizeSpeech("spoken-text-9913"));
    for (const error of [first, second]) {
      expect(error.message).not.toContain("SECRET-BODY-TEXT");
      expect(error.message).not.toContain("spoken-text-9913");
      expect(JSON.stringify(error)).not.toContain("SECRET-BODY-TEXT");
    }
  });
});

describe("bbff voice api: messages for the UI", () => {
  test("every reason and error kind maps to a short English message", () => {
    const reasons: BbffVoiceReason[] = ["not_configured", "rate_limited", "daily_limit", "unavailable"];
    for (const reason of reasons) {
      const key = voiceErrorKey(new BbffVoiceError("server", 503, reason));
      expect(key).toBe(`bbff_voice.error_${reason}`);
      expect(t(key)).not.toBe(key);
    }
    expect(t(voiceErrorKey(new BbffVoiceError("server", 503, "not_configured")))).toBe("Voice isn't set up yet.");
    expect(voiceErrorKey(new BbffDataError("unauthorized"))).toBe("bbff_voice.error_unauthorized");
    expect(voiceErrorKey(new BbffDataError("network"))).toBe("bbff_voice.error_network");
    expect(voiceErrorKey(new BbffDataError("not_configured"))).toBe("bbff_voice.error_not_configured");
    expect(voiceErrorKey(new BbffDataError("server"))).toBe("bbff_voice.error_server");
    expect(voiceErrorKey(new Error("boom"))).toBe("bbff_voice.error_server");
    for (const key of ["error_unauthorized", "error_network", "error_server", "error_mic_denied", "error_mic_missing", "error_mic_failed", "error_socket_failed", "error_audio_unavailable"]) {
      expect(t(`bbff_voice.${key}`)).not.toBe(`bbff_voice.${key}`);
    }
  });
});
