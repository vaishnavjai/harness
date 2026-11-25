import { describe, expect, test } from "bun:test";
import type { BbffChat } from "../src/app/lib/bbff-chat-store";
import { createBbffChatStore } from "./bbff-user-store";


function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

describe("BBFF chat cache reconciliation", () => {
  test("imports cloud chats and merges immutable messages by id", () => {
    const store = createBbffChatStore({ storage: memoryStorage() });
    const chat: BbffChat = { id: "cloud-chat", title: "Remote", createdAt: 100, updatedAt: 200, messages: [] };
    store.importChat(chat);
    store.mergeMessages(chat.id, [
      { id: "m1", role: "user", content: "hello", createdAt: 110 },
      { id: "m1", role: "user", content: "hello", createdAt: 110 },
      { id: "m2", role: "assistant", content: "reply", createdAt: 120 },
    ]);
    expect(store.getChat(chat.id)?.messages.map((message) => message.id)).toEqual(["m1", "m2"]);
    expect(store.listChats()[0]?.id).toBe(chat.id);
  });

  test("metadata-only summaries persist their has-messages flag", () => {
    const memory = memoryStorage();
    const store = createBbffChatStore({ storage: memory });
    store.importChat({ id: "metadata", title: "Remote", createdAt: 10, updatedAt: 20, messages: [] });
    store.setChatSyncSummary("metadata", { hasMessages: true });
    expect(store.listChats()[0]?.hasMessages).toBe(true);
    const reloaded = createBbffChatStore({ storage: memory });
    expect(reloaded.listChats()[0]?.hasMessages).toBe(true);
  });

  test("cap evicts a synced chat first and temporarily exceeds cap when the rest are unsynced", () => {
    let id = 0;
    const store = createBbffChatStore({ storage: memoryStorage(), now: () => ++id, newId: () => `cap-${++id}` });
    const first = store.createChat();
    store.setChatSyncSummary(first.id, { syncedVersion: `${first.updatedAt}:` });
    for (let index = 0; index < 200; index += 1) store.createChat();
    expect(store.getChat(first.id)).toBeNull();
    expect(store.listChats()).toHaveLength(200);
  });

  test("does not evict unsynced chats when all 200 existing conversations are dirty", () => {
    let id = 0;
    const store = createBbffChatStore({ storage: memoryStorage(), now: () => ++id, newId: () => `dirty-${++id}` });
    for (let index = 0; index < 201; index += 1) store.createChat();
    expect(store.listChats()).toHaveLength(201);
  });
});
