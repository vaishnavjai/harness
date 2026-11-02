import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  BbffDataError,
  createBbffDataClient,
  getBbffDataClient,
  type BbffDataDeps,
} from "../src/app/lib/bbff-data";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";

const CONFIG = { supabaseUrl: "https://fake-project.supabase.test", supabaseAnonKey: "fake-anon-key" };

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function fakeFetch(responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const next = responses.shift() ?? new Response("[]", { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { impl, calls };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function fakeProvider(initial: SupabaseSession | null) {
  let session = initial;
  const stored: SupabaseSession[] = [];
  const provider: AccessTokenProvider = {
    getToken: async () => session?.accessToken ?? null,
    getSession: async () => session,
    setSession: async (next) => {
      session = next;
      stored.push(next);
    },
    signOut: async () => {
      session = null;
    },
    subscribe: () => () => {},
  };
  return { provider, stored };
}

const SESSION: SupabaseSession = { accessToken: "user-token-1", refreshToken: "refresh-1", expiresAt: 4_000_000_000 };

function client(responses: Array<Response | Error>, extra?: Partial<BbffDataDeps> & { session?: SupabaseSession | null }) {
  const fetchMock = fakeFetch(responses);
  const tokens = fakeProvider(extra?.session === undefined ? SESSION : extra.session);
  let refreshCalls = 0;
  const data = createBbffDataClient({
    fetchImpl: fetchMock.impl,
    tokenProvider: tokens.provider,
    config: CONFIG,
    refresh: async () => {
      refreshCalls++;
      return { accessToken: "user-token-2", refreshToken: "refresh-2", expiresAt: 4_000_000_100 };
    },
    ...extra,
  });
  return { data, calls: fetchMock.calls, stored: tokens.stored, refreshCalls: () => refreshCalls };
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

describe("bbff data client: requests", () => {
  test("select sends the user token as bearer and builds PostgREST query", async () => {
    const { data, calls } = client([json([{ id: 1 }])]);
    const rows = await data.select("events", {
      columns: ["id", "title"],
      filters: {
        owner: { eq: "u1" },
        kind: { in: ["a", 'b"c', "d,e"] },
        starts_at: { gte: "2026-01-01", lte: "2026-02-01" },
        deleted_at: { is: null },
      },
      order: [{ column: "starts_at" }, { column: "id", ascending: false }],
      limit: 20,
    });
    expect(rows).toEqual([{ id: 1 }]);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe("https://fake-project.supabase.test/rest/v1/events");
    expect(url.searchParams.get("select")).toBe("id,title");
    expect(url.searchParams.get("owner")).toBe("eq.u1");
    expect(url.searchParams.get("kind")).toBe('in.("a","b\\"c","d,e")');
    expect(url.searchParams.getAll("starts_at")).toEqual(["gte.2026-01-01", "lte.2026-02-01"]);
    expect(url.searchParams.get("deleted_at")).toBe("is.null");
    expect(url.searchParams.get("order")).toBe("starts_at.asc,id.desc");
    expect(url.searchParams.get("limit")).toBe("20");
    expect(calls[0].method).toBe("GET");
    expect(calls[0].headers.apikey).toBe("fake-anon-key");
    expect(calls[0].headers.Authorization).toBe("Bearer user-token-1");
    expect(calls[0].headers.Authorization).not.toContain("fake-anon-key");
    expect(calls[0].headers["Content-Type"]).toBe("application/json");
  });

  test("select range maps to offset and limit", async () => {
    const { data, calls } = client([json([])]);
    await data.select("events", { range: { from: 50, to: 99 }, limit: 5 });
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("select")).toBe("*");
    expect(url.searchParams.get("offset")).toBe("50");
    expect(url.searchParams.get("limit")).toBe("50");
  });

  test("select supports additive filters: neq, lt, gt, not.is.null and or expression", async () => {
    const { data, calls } = client([json([{ id: 2 }])]);
    const rows = await data.select("calendar_events", {
      columns: ["id", "title"],
      filters: {
        kind: { neq: "ics" },
        starts_at: { lt: "2026-11-01T00:00:00.000Z", gt: "2026-10-01T00:00:00.000Z" },
        rrule: { not: { is: null } },
      },
      or: "rrule.not.is.null,ends_at.gte.2026-10-01T00:00:00.000Z",
    });
    expect(rows).toEqual([{ id: 2 }]);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("kind")).toBe("neq.ics");
    expect(url.searchParams.getAll("starts_at")).toEqual(["gt.2026-10-01T00:00:00.000Z", "lt.2026-11-01T00:00:00.000Z"]);
    expect(url.searchParams.get("rrule")).toBe("not.is.null");
    expect(url.searchParams.get("or")).toBe("(rrule.not.is.null,ends_at.gte.2026-10-01T00:00:00.000Z)");
  });

  test("maybeSingle and single return the single row or null/throw", async () => {
    const { data: dataHit } = client([json([{ id: 10, title: "Hit" }])]);
    const hit = await dataHit.maybeSingle<{ id: number; title: string }>("events", {
      filters: { id: { eq: 10 } },
    });
    expect(hit).toEqual({ id: 10, title: "Hit" });

    const { data: dataMiss, calls: missCalls } = client([json([])]);
    const miss = await dataMiss.maybeSingle("events", {
      filters: { id: { eq: 999 } },
    });
    expect(miss).toBeNull();
    expect(new URL(missCalls[0].url).searchParams.get("limit")).toBe("1");

    const { data: dataSingle } = client([json([{ id: 11, title: "Single" }])]);
    expect(await dataSingle.single("events", { filters: { id: { eq: 11 } } })).toEqual({ id: 11, title: "Single" });

    const { data: dataSingleEmpty } = client([json([])]);
    const error = await rejection(dataSingleEmpty.single("events", { filters: { id: { eq: 999 } } }));
    expect(error.kind).toBe("not_found");
    expect(error.status).toBe(404);
  });

  test("insert returns the created rows", async () => {
    const { data, calls } = client([json([{ id: 7, title: "x" }], 201)]);
    const rows = await data.insert("events", { title: "x" });
    expect(rows).toEqual([{ id: 7, title: "x" }]);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers.Prefer).toBe("return=representation");
    expect(calls[0].body).toBe(JSON.stringify({ title: "x" }));
  });

  test("update and delete send their filter", async () => {
    const { data, calls } = client([json([{ id: 1 }]), json([{ id: 1 }])]);
    await data.update("events", { title: "y" }, { filters: { id: { eq: 1 } } });
    await data.delete("events", { filters: { id: { in: [1, 2] } } });
    expect(calls[0].method).toBe("PATCH");
    expect(new URL(calls[0].url).searchParams.get("id")).toBe("eq.1");
    expect(calls[0].body).toBe(JSON.stringify({ title: "y" }));
    expect(calls[1].method).toBe("DELETE");
    expect(new URL(calls[1].url).searchParams.get("id")).toBe("in.(1,2)");
    expect(calls[1].body).toBeUndefined();
  });

  test("update and delete without a filter throw before any request", async () => {
    const { data, calls } = client([]);
    for (const filters of [undefined, {}, { id: {} }]) {
      const updateError = await rejection(data.update("events", { title: "y" }, { filters } as never));
      expect(updateError.kind).toBe("bad_request");
      const deleteError = await rejection(data.delete("events", { filters } as never));
      expect(deleteError.kind).toBe("bad_request");
    }
    expect(calls).toHaveLength(0);
  });

  test("upsert sets on_conflict and merge-duplicates", async () => {
    const { data, calls } = client([json([{ id: 1 }])]);
    await data.upsert("settings", [{ user_id: "u1", key: "k", value: 1 }], { onConflict: ["user_id", "key"] });
    expect(new URL(calls[0].url).searchParams.get("on_conflict")).toBe("user_id,key");
    expect(calls[0].headers.Prefer).toBe("resolution=merge-duplicates,return=representation");
  });

  test("rpc posts args to /rest/v1/rpc/<name>", async () => {
    const { data, calls } = client([json({ ok: true })]);
    expect(await data.rpc("next_reminder", { limit: 1 })).toEqual({ ok: true });
    expect(calls[0].url).toBe("https://fake-project.supabase.test/rest/v1/rpc/next_reminder");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toBe(JSON.stringify({ limit: 1 }));
  });

  test("callFunction returns JSON or the raw Response for binary bodies", async () => {
    const audio = new Uint8Array([1, 2, 3]);
    const { data, calls } = client([json({ token: "t" }), new Response(audio, { status: 200 })]);
    expect(await data.callFunction("bbff-stt-token", { lang: "en" })).toEqual({ token: "t" });
    const response = await data.callFunction("bbff-tts", { text: "hi" }, { responseType: "response" });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
    expect(calls[0].url).toBe("https://fake-project.supabase.test/functions/v1/bbff-stt-token");
    expect(calls[1].url).toBe("https://fake-project.supabase.test/functions/v1/bbff-tts");
    expect(calls[1].headers.Authorization).toBe("Bearer user-token-1");
    expect(calls[1].headers.apikey).toBe("fake-anon-key");
  });

  test("download GETs a private storage object with the user token and returns the unread Response; other paths are refused", async () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const { data, calls } = client([new Response(bytes, { status: 200 })]);
    const response = await data.download("/storage/v1/object/authenticated/call-recordings/u1/a%20b.wav");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe("https://fake-project.supabase.test/storage/v1/object/authenticated/call-recordings/u1/a%20b.wav");
    expect(calls[0].headers.Authorization).toBe("Bearer user-token-1");
    expect(calls[0].headers.apikey).toBe("fake-anon-key");

    for (const path of ["/rest/v1/events", "/storage/v1/object/public/x/y", "storage/v1/object/authenticated/x", ""]) {
      expect((await rejection(data.download(path))).kind).toBe("bad_request");
    }
    expect(calls).toHaveLength(1);
  });

  test("rejects unsafe table and function names before any request", async () => {
    const { data, calls } = client([]);
    expect((await rejection(data.select("../auth"))).kind).toBe("bad_request");
    expect((await rejection(data.callFunction("a/b"))).kind).toBe("bad_request");
    expect(calls).toHaveLength(0);
  });
});

describe("bbff data client: errors and auth", () => {
  test("maps HTTP status and network failures to error kinds", async () => {
    const cases: Array<[Response | Error, string, number | undefined]> = [
      [new Response("", { status: 400 }), "bad_request", 400],
      [new Response("", { status: 403 }), "forbidden", 403],
      [new Response("", { status: 404 }), "not_found", 404],
      [new Response("", { status: 409 }), "bad_request", 409],
      [new Response("", { status: 429 }), "rate_limited", 429],
      [new Response("", { status: 503 }), "server", 503],
      [new TypeError("offline"), "network", undefined],
    ];
    for (const [response, kind, status] of cases) {
      const { data } = client([response]);
      const error = await rejection(data.select("events"));
      expect(error.kind).toBe(kind as never);
      expect(error.status).toBe(status);
    }
  });

  test("401 forces one token refresh and retries once with the new token", async () => {
    const { data, calls, stored, refreshCalls } = client([new Response("", { status: 401 }), json([{ id: 1 }])]);
    expect(await data.select("events")).toEqual([{ id: 1 }]);
    expect(refreshCalls()).toBe(1);
    expect(stored.map((s) => s.accessToken)).toEqual(["user-token-2"]);
    expect(calls.map((c) => c.headers.Authorization)).toEqual(["Bearer user-token-1", "Bearer user-token-2"]);
  });

  test("a second 401 fails as unauthorized without another retry", async () => {
    const { data, calls, refreshCalls } = client([new Response("", { status: 401 }), new Response("", { status: 401 })]);
    const error = await rejection(data.select("events"));
    expect(error.kind).toBe("unauthorized");
    expect(error.status).toBe(401);
    expect(calls).toHaveLength(2);
    expect(refreshCalls()).toBe(1);
  });

  test("a failed refresh after 401 fails as unauthorized", async () => {
    const { data, calls } = client([new Response("", { status: 401 })], {
      refresh: async () => {
        throw new Error("refresh rejected");
      },
    });
    expect((await rejection(data.select("events"))).kind).toBe("unauthorized");
    expect(calls).toHaveLength(1);
  });

  test("concurrent 401s share one forced refresh", async () => {
    const { data, refreshCalls } = client([
      new Response("", { status: 401 }),
      new Response("", { status: 401 }),
      json([]),
      json([]),
    ]);
    await Promise.all([data.select("a"), data.select("b")]);
    expect(refreshCalls()).toBe(1);
  });

  test("no session rejects as unauthorized without sending a request", async () => {
    const { data, calls } = client([], { session: null });
    expect((await rejection(data.select("events"))).kind).toBe("unauthorized");
    expect((await rejection(data.callFunction("bbff-tts", {}))).kind).toBe("unauthorized");
    expect(calls).toHaveLength(0);
  });

  test("missing configuration rejects as not_configured without sending a request", async () => {
    const { data, calls } = client([], { config: { supabaseUrl: "", supabaseAnonKey: "" } });
    expect((await rejection(data.select("events"))).kind).toBe("not_configured");
    expect(calls).toHaveLength(0);
  });
});

describe("bbff data client: shared instance through the real defaults", () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: originalWindow });
    globalThis.fetch = originalFetch;
  });

  function stubDesktop(options: { supabaseUrl: string; supabaseAnonKey: string; session: SupabaseSession | null }) {
    let session = options.session;
    const invoked: string[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        __HARNESS_ELECTRON__: {
          meta: { distribution: { flavor: "enterprise", supabaseUrl: options.supabaseUrl, supabaseAnonKey: options.supabaseAnonKey } },
          invokeDesktop: async (name: string, arg?: unknown) => {
            invoked.push(name);
            if (name === "authReadSession") return session;
            if (name === "authStoreSession") session = arg as SupabaseSession;
            return undefined;
          },
        },
      },
    });
    return { invoked, current: () => session };
  }

  test("uses the shared token provider, refreshes on 401 and stores the new session", async () => {
    const desktop = stubDesktop({ ...CONFIG, session: SESSION });
    const fetchMock = fakeFetch([
      new Response("", { status: 401 }),
      json({ access_token: "user-token-9", refresh_token: "refresh-9", expires_in: 3600 }),
      json([{ id: 3 }]),
    ]);
    globalThis.fetch = fetchMock.impl;

    expect(await getBbffDataClient().select("events")).toEqual([{ id: 3 }]);
    expect(fetchMock.calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/rest/v1/events",
      "/auth/v1/token",
      "/rest/v1/events",
    ]);
    expect(fetchMock.calls[2].headers.Authorization).toBe("Bearer user-token-9");
    expect(desktop.current()?.accessToken).toBe("user-token-9");
    expect(desktop.invoked).toContain("authStoreSession");
  });

  test("signed-out shared client sends nothing", async () => {
    stubDesktop({ ...CONFIG, session: null });
    const fetchMock = fakeFetch([]);
    globalThis.fetch = fetchMock.impl;
    expect((await rejection(getBbffDataClient().insert("events", { title: "x" }))).kind).toBe("unauthorized");
    expect(fetchMock.calls).toHaveLength(0);
  });

  test("a build without Supabase configuration sends nothing", async () => {
    stubDesktop({ supabaseUrl: "", supabaseAnonKey: "", session: SESSION });
    const fetchMock = fakeFetch([]);
    globalThis.fetch = fetchMock.impl;
    expect((await rejection(getBbffDataClient().select("events"))).kind).toBe("not_configured");
    expect(fetchMock.calls).toHaveLength(0);
  });
});

describe("service-role guard", () => {
  test("no service-role key or name appears in app, server or desktop main-process source", () => {
    const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
    const roots = ["apps/app/src", "apps/server/src", "apps/desktop/electron"];
    const skipDirs = new Set(["node_modules", "dist", "dist-electron"]);
    const extensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);
    const pattern = /service_role/i;
    const offenders: string[] = [];
    let scanned = 0;

    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (!skipDirs.has(entry)) walk(full);
          continue;
        }
        if (!extensions.has(path.extname(entry))) continue;
        scanned++;
        if (pattern.test(readFileSync(full, "utf8"))) offenders.push(path.relative(repoRoot, full));
      }
    };
    for (const root of roots) walk(path.join(repoRoot, root));

    expect(scanned).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
  }, 60_000);
});
