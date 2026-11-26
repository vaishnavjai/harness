import { describe, expect, test } from "bun:test";

import {
  createBbffRealtimeClient,
  MAX_BACKOFF_MS,
  realtimeSocketUrl,
  subscribeToTable,
  type BbffRealtimeChange,
  type BbffRealtimeStatus,
  type BbffWebSocketLike,
} from "../src/app/lib/bbff-realtime";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";

const CONFIG = { supabaseUrl: "https://fake-project.supabase.test", supabaseAnonKey: "fake-anon-key" };

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

type Sent = { topic: string; event: string; payload: any; ref: string; join_ref?: string };

class FakeSocket implements BbffWebSocketLike {
  sent: Sent[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.({});
  }
  receive(message: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  lastJoin(topic: string) {
    return [...this.sent].reverse().find((m) => m.topic === topic && m.event === "phx_join");
  }
  replyOk(topic: string) {
    const join = this.lastJoin(topic);
    this.receive({ topic, event: "phx_reply", ref: join?.ref, payload: { status: "ok", response: {} } });
  }
}

function fakeTimers() {
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const delays: number[] = [];
  return {
    delays,
    pending: () => timers.size,
    setTimeout: (fn: () => void, ms: number) => {
      const id = ++nextId;
      timers.set(id, { at: now + ms, fn });
      delays.push(ms);
      return id;
    },
    clearTimeout: (id: unknown) => {
      timers.delete(id as number);
    },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await flush();
      }
      now = end;
    },
  };
}

function fakeTokens(initial: string | null) {
  let token = initial;
  let listener: ((session: SupabaseSession | null) => void) | null = null;
  let getTokenCalls = 0;
  const provider: AccessTokenProvider = {
    getToken: async () => {
      getTokenCalls++;
      return token;
    },
    getSession: async () => null,
    setSession: async () => {},
    signOut: async () => {},
    subscribe: (cb) => {
      listener = cb;
      return () => {
        listener = null;
      };
    },
  };
  return {
    provider,
    getTokenCalls: () => getTokenCalls,
    hasListener: () => listener !== null,
    emit(next: string | null) {
      token = next;
      listener?.(next ? { accessToken: next, refreshToken: "r", expiresAt: 4_000_000_000 } : null);
    },
  };
}

function setup(options?: { token?: string | null; failSocket?: boolean }) {
  const timers = fakeTimers();
  const tokens = fakeTokens(options?.token === undefined ? "user-token-1" : options.token);
  const sockets: FakeSocket[] = [];
  const client = createBbffRealtimeClient({
    config: CONFIG,
    tokenProvider: tokens.provider,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    createWebSocket: (url) => {
      if (options?.failSocket) throw new Error("cannot open");
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
  });
  return { client, timers, tokens, sockets };
}

function track() {
  const statuses: BbffRealtimeStatus[] = [];
  const changes: BbffRealtimeChange[] = [];
  return { statuses, changes, onStatus: (s: BbffRealtimeStatus) => statuses.push(s), onChange: (c: BbffRealtimeChange) => changes.push(c) };
}

const TOPIC = "realtime:public:events";
const SYSTEM_ERROR = { topic: TOPIC, event: "system", payload: { status: "error", extension: "postgres_changes", message: "Subscription rejected" } };
const SYSTEM_OK = { topic: TOPIC, event: "system", payload: { status: "ok", extension: "postgres_changes", message: "Subscribed to PostgreSQL" } };
const CHANGE = { topic: TOPIC, event: "postgres_changes", payload: { data: { type: "INSERT", record: { id: 1 }, old_record: {} } } };

const joinCount = (socket: FakeSocket) => socket.sent.filter((m) => m.event === "phx_join").length;

function answerHeartbeats(socket: FakeSocket) {
  for (const m of socket.sent) {
    if (m.topic === "phoenix" && m.event === "heartbeat") socket.receive({ topic: "phoenix", event: "phx_reply", ref: m.ref, payload: { status: "ok" } });
  }
}

/** Advances the clock in short steps so every heartbeat is answered before the next one is due. */
async function advanceHealthy(timers: ReturnType<typeof fakeTimers>, socket: FakeSocket, ms: number) {
  for (let left = ms; left > 0; ) {
    const step = Math.min(left, 5_000);
    await timers.advance(step);
    answerHeartbeats(socket);
    left -= step;
  }
}

async function subscribedAndOpen() {
  const harness = setup();
  harness.client.subscribeToTable({ table: "events" }, () => {});
  await flush();
  harness.sockets[0].open();
  return { ...harness, socket: harness.sockets[0] };
}

/** The server accepts the join, then rejects the postgres_changes subscription. */
function acceptThenReject(socket: FakeSocket) {
  socket.replyOk(TOPIC);
  socket.receive(SYSTEM_ERROR);
}

describe("bbff realtime", () => {
  test("builds the documented websocket URL from the Supabase config", () => {
    expect(realtimeSocketUrl(CONFIG)).toBe(
      "wss://fake-project.supabase.test/realtime/v1/websocket?apikey=fake-anon-key&vsn=1.0.0",
    );
  });

  test("joins with postgres_changes config and the user token, then goes live and delivers changes", async () => {
    const { client, sockets } = setup();
    const t = track();
    client.subscribeToTable({ table: "events", filter: "owner=eq.u1", onStatus: t.onStatus }, t.onChange);
    expect(t.statuses).toEqual(["connecting"]);
    await flush();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe(realtimeSocketUrl(CONFIG));

    sockets[0].open();
    const join = sockets[0].lastJoin("realtime:public:events");
    expect(join?.payload.access_token).toBe("user-token-1");
    expect(join?.payload.config.postgres_changes).toEqual([
      { event: "*", schema: "public", table: "events", filter: "owner=eq.u1" },
    ]);
    expect(join?.join_ref).toBe(join?.ref);

    sockets[0].replyOk("realtime:public:events");
    expect(t.statuses).toEqual(["connecting", "live"]);

    sockets[0].receive({
      topic: "realtime:public:events",
      event: "postgres_changes",
      payload: {
        ids: [1],
        data: { type: "UPDATE", schema: "public", table: "events", commit_timestamp: "2026-01-01T00:00:00Z", record: { id: 1, title: "b" }, old_record: { id: 1 } },
      },
    });
    expect(t.changes).toEqual([
      { eventType: "UPDATE", schema: "public", table: "events", commitTimestamp: "2026-01-01T00:00:00Z", new: { id: 1, title: "b" }, old: { id: 1 } },
    ]);
  });

  test("filters events locally and survives a throwing listener", async () => {
    const { client, sockets } = setup();
    const seen: string[] = [];
    client.subscribeToTable({ table: "events", events: ["INSERT", "DELETE"] }, (c) => {
      seen.push(c.eventType);
      throw new Error("listener bug");
    });
    await flush();
    sockets[0].open();
    expect(sockets[0].lastJoin("realtime:public:events")?.payload.config.postgres_changes.map((b: any) => b.event)).toEqual(["INSERT", "DELETE"]);
    sockets[0].replyOk("realtime:public:events");
    for (const type of ["INSERT", "UPDATE", "DELETE"]) {
      sockets[0].receive({ topic: "realtime:public:events", event: "postgres_changes", payload: { data: { type, record: {}, old_record: {} } } });
    }
    expect(seen).toEqual(["INSERT", "DELETE"]);
  });

  test("shares one socket across subscriptions and keeps topics unique", async () => {
    const { client, sockets } = setup();
    client.subscribeToTable({ table: "events" }, () => {});
    client.subscribeToTable({ table: "events", filter: "id=eq.2" }, () => {});
    client.subscribeToTable({ table: "reminders" }, () => {});
    await flush();
    expect(sockets).toHaveLength(1);
    sockets[0].open();
    expect(sockets[0].sent.filter((m) => m.event === "phx_join").map((m) => m.topic)).toEqual([
      "realtime:public:events",
      "realtime:public:events:2",
      "realtime:public:reminders",
    ]);
  });

  test("sends a heartbeat every 25 s and reconnects when one goes unanswered", async () => {
    const { client, sockets, timers } = setup();
    const t = track();
    client.subscribeToTable({ table: "events", onStatus: t.onStatus }, () => {});
    await flush();
    sockets[0].open();
    sockets[0].replyOk("realtime:public:events");

    await timers.advance(25_000);
    const heartbeat = sockets[0].sent.find((m) => m.topic === "phoenix" && m.event === "heartbeat");
    expect(heartbeat).toBeDefined();
    sockets[0].receive({ topic: "phoenix", event: "phx_reply", ref: heartbeat!.ref, payload: { status: "ok" } });

    await timers.advance(25_000);
    expect(sockets[0].closed).toBe(false);
    await timers.advance(25_000);
    expect(sockets[0].closed).toBe(true);
    expect(t.statuses.at(-1)).toBe("lost");

    await timers.advance(1_000);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    sockets[1].replyOk("realtime:public:events");
    expect(t.statuses.at(-1)).toBe("live");
  });

  test("sends the fresh token to joined channels when the provider refreshes", async () => {
    const { client, sockets, tokens } = setup();
    client.subscribeToTable({ table: "events" }, () => {});
    await flush();
    sockets[0].open();
    sockets[0].replyOk("realtime:public:events");

    tokens.emit("user-token-2");
    const message = sockets[0].sent.at(-1);
    expect(message?.event).toBe("access_token");
    expect(message?.topic).toBe("realtime:public:events");
    expect(message?.payload).toEqual({ access_token: "user-token-2" });
  });

  test("without a session it reports lost and retries with backoff capped at 30 s", async () => {
    const { client, sockets, timers, tokens } = setup({ token: null });
    const t = track();
    client.subscribeToTable({ table: "events", onStatus: t.onStatus }, () => {});
    await flush();
    expect(t.statuses).toEqual(["connecting", "lost"]);

    await timers.advance(10 * 60_000);
    expect(sockets).toHaveLength(0);
    expect(timers.delays.slice(0, 7)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    expect(Math.max(...timers.delays)).toBe(MAX_BACKOFF_MS);
    // No hot loop: about 20 attempts in 10 minutes, not thousands.
    expect(tokens.getTokenCalls()).toBeLessThan(30);

    tokens.emit("user-token-3");
    await flush();
    expect(sockets).toHaveLength(1);
    sockets[0].open();
    expect(sockets[0].lastJoin("realtime:public:events")?.payload.access_token).toBe("user-token-3");
  });

  test("a rejected join is retried on the same socket after a backoff", async () => {
    const { client, sockets, timers } = setup();
    const t = track();
    client.subscribeToTable({ table: "events", onStatus: t.onStatus }, () => {});
    await flush();
    sockets[0].open();
    const first = sockets[0].lastJoin("realtime:public:events");
    sockets[0].receive({ topic: "realtime:public:events", event: "phx_reply", ref: first?.ref, payload: { status: "error", response: { reason: "unauthorized" } } });
    expect(t.statuses.at(-1)).toBe("lost");

    await timers.advance(999);
    expect(sockets[0].lastJoin("realtime:public:events")?.ref).toBe(first?.ref);
    await timers.advance(1);
    expect(sockets[0].lastJoin("realtime:public:events")?.ref).not.toBe(first?.ref);
    sockets[0].replyOk("realtime:public:events");
    expect(t.statuses.at(-1)).toBe("live");
    expect(sockets).toHaveLength(1);
  });

  test("a join the server accepts and then rejects backs off 1, 2, 4, 8, 16 and 30 s, and stays at 30 s", async () => {
    const { timers, socket, sockets } = await subscribedAndOpen();
    for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]) {
      acceptThenReject(socket);
      const before = joinCount(socket);
      await advanceHealthy(timers, socket, wait - 1);
      expect(joinCount(socket)).toBe(before);
      await advanceHealthy(timers, socket, 1);
      expect(joinCount(socket)).toBe(before + 1);
    }
    expect(sockets).toHaveLength(1);
  });

  test("a subscription rejected over and over joins at most 25 times in 10 minutes", async () => {
    const { timers, socket } = await subscribedAndOpen();
    let elapsed = 0;
    while (elapsed < 600_000) {
      const before = joinCount(socket);
      acceptThenReject(socket);
      while (joinCount(socket) === before && elapsed < 600_000) {
        await advanceHealthy(timers, socket, 1_000);
        elapsed += 1_000;
      }
    }
    expect(joinCount(socket)).toBeLessThanOrEqual(25);
  });

  for (const [name, confirmation] of [
    ["a system ok from the subscription", SYSTEM_OK],
    ["a delivered postgres_changes message", CHANGE],
  ] as const) {
    test(`${name} resets the backoff`, async () => {
      const { timers, socket } = await subscribedAndOpen();
      for (const wait of [1_000, 2_000, 4_000]) {
        acceptThenReject(socket);
        await advanceHealthy(timers, socket, wait);
      }
      socket.replyOk(TOPIC);
      socket.receive(confirmation);
      socket.receive(SYSTEM_ERROR);
      const before = joinCount(socket);
      await advanceHealthy(timers, socket, 999);
      expect(joinCount(socket)).toBe(before);
      await advanceHealthy(timers, socket, 1);
      expect(joinCount(socket)).toBe(before + 1);
    });
  }

  test("a closed socket marks channels lost and reconnects", async () => {
    const { client, sockets, timers } = setup();
    const t = track();
    client.subscribeToTable({ table: "events", onStatus: t.onStatus }, () => {});
    await flush();
    sockets[0].open();
    sockets[0].replyOk("realtime:public:events");
    sockets[0].onclose?.({});
    expect(t.statuses.at(-1)).toBe("lost");
    await timers.advance(1_000);
    expect(sockets).toHaveLength(2);
  });

  test("a socket that cannot be created reports lost and keeps retrying", async () => {
    const { client, timers } = setup({ failSocket: true });
    const t = track();
    expect(() => client.subscribeToTable({ table: "events", onStatus: t.onStatus }, () => {})).not.toThrow();
    await flush();
    expect(t.statuses).toEqual(["connecting", "lost"]);
    await timers.advance(1_000);
    expect(t.statuses.at(-1)).toBe("lost");
    expect(timers.pending()).toBe(1);
  });

  test("unsubscribe leaves the channel; the last one closes the socket and stops all timers", async () => {
    const { client, sockets, timers, tokens } = setup();
    const offA = client.subscribeToTable({ table: "events" }, () => {});
    const offB = client.subscribeToTable({ table: "reminders" }, () => {});
    await flush();
    sockets[0].open();
    sockets[0].replyOk("realtime:public:events");

    offA();
    const leave = sockets[0].sent.at(-1);
    expect(leave?.event).toBe("phx_leave");
    expect(leave?.topic).toBe("realtime:public:events");
    expect(sockets[0].closed).toBe(false);

    offB();
    offB();
    expect(sockets[0].closed).toBe(true);
    expect(timers.pending()).toBe(0);
    expect(tokens.hasListener()).toBe(false);
  });

  test("the shared subscribeToTable never throws and degrades to lost without configuration", async () => {
    const statuses: BbffRealtimeStatus[] = [];
    let off: () => void = () => {};
    expect(() => {
      off = subscribeToTable({ table: "events", onStatus: (s) => statuses.push(s) }, () => {});
    }).not.toThrow();
    await flush();
    expect(statuses).toEqual(["connecting", "lost"]);
    expect(() => off()).not.toThrow();
  });
});
