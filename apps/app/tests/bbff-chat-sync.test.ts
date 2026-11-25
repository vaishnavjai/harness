import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { BbffDataClient } from "../src/app/lib/bbff-data";
import type { BbffChat } from "../src/app/lib/bbff-chat-store";
import { createBbffChatStore } from "./bbff-user-store";
import { createBbffChatSync } from "../src/app/lib/bbff-chat-sync";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";

const registered = typeof window === "undefined";
if (registered) GlobalRegistrator.register({ url: "http://localhost/" });
afterAll(async () => { if (registered) await GlobalRegistrator.unregister(); });

type Call = { method: string; table: string; options?: unknown; rows?: Record<string, unknown> | Record<string, unknown>[] };
function callRows(call: Call): Record<string, unknown>[] {
  if (!call.rows) return [];
  return Array.isArray(call.rows) ? call.rows : [call.rows];
}
class FakeClient implements BbffDataClient {
  calls: Call[] = [];
  chats = new Map<string, Record<string, unknown>>();
  messages = new Map<string, Record<string, unknown>>();
  remoteChats: Record<string, unknown>[] = [];
  failInsert = false;
  failChatDelete = false;
  pages: Record<string, unknown>[][] = [];
  async select<T>(table: string, options?: Parameters<BbffDataClient["select"]>[1]): Promise<T[]> {
    this.calls.push({ method: "select", table, options });
    if (table === "chats") return this.remoteChats as T[];
    const offset = options?.range?.from ?? 0;
    return (this.pages[offset / 1000] ?? []) as T[];
  }
  async maybeSingle<T>(table: string, options?: Parameters<BbffDataClient["maybeSingle"]>[1]): Promise<T | null> {
    this.calls.push({ method: "maybeSingle", table, options });
    const id = options?.filters?.id?.eq;
    return (typeof id === "string" && this.chats.has(id) ? { id } : null) as T | null;
  }
  async single<T>(): Promise<T> { throw new Error("unused"); }
  async insert<T>(table: string, rows: Record<string, unknown> | Record<string, unknown>[]): Promise<T[]> {
    this.calls.push({ method: "insert", table, rows });
    if (this.failInsert) throw new Error("fake failure");
    for (const row of Array.isArray(rows) ? rows : [rows]) if (table === "chats") this.chats.set(String(row.id), row);
    return [];
  }
  async update<T>(table: string, rows: Record<string, unknown>, options: Parameters<BbffDataClient["update"]>[2]): Promise<T[]> {
    this.calls.push({ method: "update", table, rows, options }); return [];
  }
  async delete<T>(table: string, options: Parameters<BbffDataClient["delete"]>[1]): Promise<T[]> {
    this.calls.push({ method: "delete", table, options });
    if (table === "chats" && this.failChatDelete) throw new Error("fake delete failure");
    return [];
  }
  async upsert<T>(table: string, rows: Record<string, unknown> | Record<string, unknown>[], options?: Parameters<BbffDataClient["upsert"]>[2]): Promise<T[]> {
    this.calls.push({ method: "upsert", table, rows, options }); return [];
  }
  async rpc<T>(): Promise<T> { throw new Error("unused"); }
  async callFunction<T>(): Promise<T> { throw new Error("unused"); }
  async download(): Promise<Response> { throw new Error("unused"); }
}

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}
function setup(client = new FakeClient()) {
  window.localStorage.clear();
  const store = createBbffChatStore({ storage: storage(), now: () => 1000, newId: () => crypto.randomUUID() });
  const token: AccessTokenProvider = { getToken: async () => "token", getSession: async () => ({ user: { id: "owner" }, accessToken: "token", refreshToken: "refresh", expiresAt: 9999999999, tokenType: "bearer" }), setSession: async () => {}, signOut: async () => {}, subscribe: () => () => {} };
  return { client, store, sync: createBbffChatSync({ storeFor: () => store, client, tokenProvider: token, enabled: () => true, configured: () => true }) };
}

describe("BBFF chat cloud synchronization", () => {
  test("pull uses one embedded-count metadata request and does not fetch unchanged bodies", async () => {
    const { client, sync } = setup();
    client.remoteChats = [{ id: "chat", title: "Remote", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", bbff_id: null, messages: [{ count: 2 }] }];
    await sync.pull();
    expect(client.calls.filter((call) => call.method === "select")).toHaveLength(1);
    expect(client.calls[0]?.options).toMatchObject({ columns: "id,title,created_at,updated_at,bbff_id,messages(count)" });
  });

  test("cloud metadata marks message-bearing chats visible while zero-message chats stay hidden", async () => {
    const { client, store, sync } = setup();
    client.remoteChats = [
      { id: "with", title: "Cloud", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", bbff_id: null, messages: [{ count: 1 }] },
      { id: "empty", title: "Empty", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", bbff_id: null, messages: [{ count: 0 }] },
    ];
    await sync.pull();
    expect(store.listChats().filter((summary) => summary.hasMessages).map((summary) => summary.id)).toEqual(["with"]);
    expect(client.calls.filter((call) => call.table === "messages")).toHaveLength(0);
  });

  test("cloud-only imports are not pushed back and a changed server timestamp refreshes existing messages", async () => {
    const { client, store, sync } = setup();
    client.remoteChats = [{ id: "remote", title: "Cloud", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-03T00:00:00Z", bbff_id: null, messages: [{ count: 2 }] }];
    await sync.pull();
    expect(client.calls.filter((call) => call.method === "upsert")).toHaveLength(0);
    const local = store.createChat();
    store.appendMessage(local.id, { role: "user", content: "local clock is later" });
    await sync.syncChat(local.id);
    client.remoteChats = [{ id: local.id, title: "Remote update", created_at: "2026-01-01T00:00:00Z", updated_at: "2001-01-01T00:00:00Z", bbff_id: null, messages: [{ count: 4 }] }];
    const before = client.calls.filter((call) => call.method === "select").length;
    await sync.pull();
    expect(client.calls.filter((call) => call.method === "select").length).toBeGreaterThan(before);
  });

  test("disabled sync exits before touching the data client", async () => {
    const client = new FakeClient();
    const store = createBbffChatStore({ storage: storage() });
    const tokenProvider: AccessTokenProvider = { getToken: async () => "token", getSession: async () => ({ user: { id: "owner" }, accessToken: "token", refreshToken: "refresh", expiresAt: 9999999999 }), setSession: async () => {}, signOut: async () => {}, subscribe: () => () => {} };
    const sync = createBbffChatSync({ storeFor: () => store, client, tokenProvider, enabled: () => false, configured: () => true });
    await sync.pull(); await sync.reconcile(); await sync.fetchMessages("chat"); await sync.syncChat("chat");
    expect(client.calls).toHaveLength(0);
  });

  test("paged open fetch uses range and continues until a short page", async () => {
    const { client, store, sync } = setup();
    const chat: BbffChat = { id: "long", title: "long", createdAt: 1, updatedAt: 2, messages: [] };
    store.importChat(chat);
    client.pages = [Array.from({ length: 1000 }, (_, i) => ({ id: `m${i}`, role: "user", content: "x", created_at: new Date(i + 1).toISOString() })), Array.from({ length: 1 }, () => ({ id: "m1000", role: "assistant", content: "y", created_at: new Date(2000).toISOString() }))];
    await sync.fetchMessages("long");
    expect(client.calls.filter((call) => call.method === "select").map((call) => call.options)).toEqual([expect.objectContaining({ range: { from: 0, to: 999 } }), expect.objectContaining({ range: { from: 1000, to: 1999 } })]);
    expect(store.getChat("long")?.messages).toHaveLength(1001);
  });

  test("rejected chat insert is swallowed and later reconcile retries", async () => {
    const { client, store, sync } = setup();
    const chat = store.createChat();
    store.appendMessage(chat.id, { role: "user", content: "private fixture text" });
    client.failInsert = true;
    await expect(sync.syncChat(chat.id)).resolves.toBeUndefined();
    expect(client.calls.some((call) => call.method === "upsert")).toBe(false);
    client.failInsert = false;
    await sync.reconcile();
    expect(client.calls.some((call) => call.method === "upsert" && call.table === "messages")).toBe(true);
  });

  test("writes chat, user messages, metadata, then assistant and skips a second clean reconcile", async () => {
    const { client, store, sync } = setup();
    const chat = store.createChat();
    store.appendMessage(chat.id, { id: "u1", role: "user", content: "user fixture" });
    store.appendMessage(chat.id, { id: "a1", role: "assistant", content: "assistant fixture" });
    await sync.syncChat(chat.id);
    expect(client.calls.filter((call) => ["insert", "upsert", "update"].includes(call.method)).map((call) => `${call.method}:${call.table}`)).toEqual(["insert:chats", "upsert:messages", "update:chats", "upsert:messages"]);
    const callCount = client.calls.length;
    await sync.syncChat(chat.id);
    expect(client.calls).toHaveLength(callCount);
  });

  test("backfill batches message inserts at 100 and records a persona change once", async () => {
    const { client, store, sync } = setup();
    const chat = store.createChat();
    for (let index = 0; index < 205; index += 1) store.appendMessage(chat.id, { id: `msg-${index}`, role: "user", content: "fixture" });
    await sync.reconcile();
    const batches = client.calls.filter((call) => call.method === "upsert").map(callRows);
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 5]);
    const calls = client.calls.length;
    await sync.reconcile();
    expect(client.calls).toHaveLength(calls);
    const updatesBeforePersona = client.calls.filter((call) => call.method === "update").length;
    store.setChatPersona(chat.id, "0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b");
    await sync.syncChat(chat.id);
    expect(client.calls.filter((call) => call.method === "update")).toHaveLength(updatesBeforePersona + 1);
  });

  test("Stop-only assistant text is excluded from cloud inserts", async () => {
    const { client, store, sync } = setup();
    const chat = store.createChat();
    store.appendMessage(chat.id, { id: "user", role: "user", content: "question" });
    store.appendMessage(chat.id, { id: "partial", role: "assistant", content: "partial response" });
    sync.markLocalOnly("owner", chat.id, "partial");
    await sync.syncChat(chat.id);
    const rows = client.calls.filter((call) => call.method === "upsert").flatMap(callRows);
    expect(rows.map((row) => row.id)).toEqual(["user"]);
  });

  test("desktop deletion tombstones retry and keep a still-listed cloud chat out of local history", async () => {
    const { client, store, sync } = setup();
    const chat = store.createChat();
    store.appendMessage(chat.id, { role: "user", content: "fixture" });
    await sync.syncChat(chat.id);
    client.remoteChats = [{ id: chat.id, title: "still there", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", bbff_id: null, messages: [{ count: 1 }] }];
    store.deleteChat(chat.id);
    client.failChatDelete = true;
    sync.markDeleted("owner", chat.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await sync.pull();
    expect(store.getChat(chat.id)).toBeNull();
    client.failChatDelete = false;
    await sync.reconcile();
    expect(client.calls.filter((call) => call.method === "delete" && call.table === "chats")).toHaveLength(3);
  });

  test("web absence removes only a previously synced unchanged chat", async () => {
    const { client, store, sync } = setup();
    const synced = store.createChat();
    store.appendMessage(synced.id, { role: "user", content: "synced" });
    await sync.syncChat(synced.id);
    client.remoteChats = [];
    await sync.pull();
    expect(store.getChat(synced.id)).toBeNull();
    const dirty = store.createChat();
    store.appendMessage(dirty.id, { role: "user", content: "unsynced" });
    await sync.pull();
    expect(store.getChat(dirty.id)).not.toBeNull();
  });

  test("two concurrent pulls join the same metadata request", async () => {
    const { client, sync } = setup();
    let finish: ((rows: Record<string, unknown>[]) => void) | undefined;
    client.select = async <T>(table: string, options?: Parameters<BbffDataClient["select"]>[1]): Promise<T[]> => {
      client.calls.push({ method: "select", table, options });
      return await new Promise<T[]>((resolve) => { finish = (rows) => resolve(rows as T[]); });
    };
    const first = sync.pull(); const second = sync.pull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish?.([]);
    await Promise.all([first, second]);
    expect(client.calls.filter((call) => call.method === "select")).toHaveLength(1);
  });
});

describe("BBFF chat sync follows the signed-in user", () => {
  function accounts() {
    window.localStorage.clear();
    const shared = storage();
    let current = "alice";
    const client = new FakeClient();
    const tokenProvider: AccessTokenProvider = { getToken: async () => "token", getSession: async () => ({ user: { id: current }, accessToken: "token", refreshToken: "refresh", expiresAt: 9999999999, tokenType: "bearer" }), setSession: async () => {}, signOut: async () => {}, subscribe: () => () => {} };
    const storeOf = (userId: string) => createBbffChatStore({ storage: shared, userId, now: () => 1000 });
    const sync = createBbffChatSync({ storeFor: storeOf, client, tokenProvider, enabled: () => true, configured: () => true });
    return { client, sync, storeOf, switchTo: (userId: string) => { current = userId; } };
  }

  test("a pull started for one user writes nothing into the store of the user who signed in meanwhile", async () => {
    const { client, sync, storeOf, switchTo } = accounts();
    let release: () => void = () => {};
    client.remoteChats = [{ id: "alice-chat", title: "Alice", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", bbff_id: null, messages: [{ count: 1 }] }];
    const select = client.select.bind(client);
    client.select = async <T>(table: string, options?: Parameters<BbffDataClient["select"]>[1]): Promise<T[]> => {
      await new Promise<void>((resolve) => { release = resolve; });
      return select<T>(table, options);
    };
    const pulling = sync.pull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    switchTo("bob");
    release();
    await pulling;
    expect(storeOf("bob").listChats()).toEqual([]);
    expect(storeOf("alice").listChats().map((chat) => chat.id)).toEqual(["alice-chat"]);
    expect(window.localStorage.getItem("bbff.u.bob.sync_state")).toBeNull();
  });

  test("pulls of different users do not join each other", async () => {
    const { client, sync, switchTo } = accounts();
    const finish: Array<() => void> = [];
    client.select = async <T>(table: string, options?: Parameters<BbffDataClient["select"]>[1]): Promise<T[]> => {
      client.calls.push({ method: "select", table, options });
      await new Promise<void>((resolve) => { finish.push(resolve); });
      return [];
    };
    const first = sync.pull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    switchTo("bob");
    const second = sync.pull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.calls.filter((call) => call.table === "chats" && call.method === "select")).toHaveLength(2);
    for (const release of finish) release();
    await Promise.all([first, second]);
  });

  test("sync state is kept per user", async () => {
    const { client, sync, storeOf, switchTo } = accounts();
    const chat = storeOf("alice").createChat()!;
    storeOf("alice").appendMessage(chat.id, { role: "user", content: "alice question" });
    await sync.syncChat(chat.id);
    expect(JSON.parse(window.localStorage.getItem("bbff.u.alice.sync_state") ?? "{}").synced).toHaveProperty(chat.id);
    expect(window.localStorage.getItem("bbff.sync_state")).toBeNull();
    switchTo("bob");
    const calls = client.calls.length;
    await sync.syncChat(chat.id);
    expect(client.calls).toHaveLength(calls);
    expect(window.localStorage.getItem("bbff.u.bob.sync_state")).toBeNull();
  });
});
