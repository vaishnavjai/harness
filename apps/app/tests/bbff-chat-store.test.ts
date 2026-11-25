import { describe, expect, test } from "bun:test";

import {
  type BbffChat,
  chatPersonaId,
} from "../src/app/lib/bbff-chat-store";
import { createBbffChatStore } from "./bbff-user-store";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

describe("bbff chat store", () => {
  test("create and list ordering: newest updatedAt first", () => {
    const memory = createMemoryStorage();
    let clock = 1000;
    let idCounter = 1;

    const store = createBbffChatStore({
      storage: memory,
      now: () => clock++,
      newId: () => `chat-${idCounter++}`,
    });

    const chat1 = store.createChat();
    const chat2 = store.createChat();
    const chat3 = store.createChat();

    expect(chat1.id).toBe("chat-1");
    expect(chat2.id).toBe("chat-2");
    expect(chat3.id).toBe("chat-3");

    const list = store.listChats();
    expect(list.map((c) => c.id)).toEqual(["chat-3", "chat-2", "chat-1"]);
    expect(list[0].updatedAt).toBeGreaterThan(list[1].updatedAt);
  });

  test("appendMessage updates chat, messages, updatedAt, and index ordering", () => {
    const memory = createMemoryStorage();
    let clock = 1000;
    let idCounter = 1;

    const store = createBbffChatStore({
      storage: memory,
      now: () => clock,
      newId: () => `id-${idCounter++}`,
    });

    clock = 1000;
    const chat1 = store.createChat();
    clock = 2000;
    const chat2 = store.createChat();

    expect(store.listChats().map((c) => c.id)).toEqual([chat2.id, chat1.id]);

    clock = 3000;
    const updated = store.appendMessage(chat1.id, {
      role: "assistant",
      content: "Hello from assistant",
    });

    expect(updated).not.toBeNull();
    expect(updated?.messages.length).toBe(1);
    expect(updated?.messages[0].content).toBe("Hello from assistant");
    expect(updated?.messages[0].role).toBe("assistant");
    expect(updated?.messages[0].createdAt).toBe(3000);
    expect(updated?.updatedAt).toBe(3000);

    const list = store.listChats();
    expect(list.map((c) => c.id)).toEqual([chat1.id, chat2.id]);
    expect(list[0].updatedAt).toBe(3000);
  });

  test("title rule: short user message, long message truncated with ellipsis, set only once", () => {
    const memory = createMemoryStorage();
    let clock = 1000;

    const store = createBbffChatStore({
      storage: memory,
      now: () => clock++,
      newId: () => "chat-title-test",
    });

    const chat = store.createChat();
    expect(chat.title).toBe("New chat");

    // Short message with extra whitespace
    store.appendMessage(chat.id, {
      role: "user",
      content: "  Hello    there,  friend!  ",
    });

    const retrieved1 = store.getChat(chat.id);
    expect(retrieved1?.title).toBe("Hello there, friend!");
    expect(store.listChats()[0].title).toBe("Hello there, friend!");

    // Subsequent user message does NOT change title (set only once while title is 'New chat')
    store.appendMessage(chat.id, {
      role: "user",
      content: "Second message that should not overwrite title",
    });

    const retrieved2 = store.getChat(chat.id);
    expect(retrieved2?.title).toBe("Hello there, friend!");

    // Test long title truncation on a fresh chat
    const longStore = createBbffChatStore({
      storage: memory,
      now: () => clock++,
      newId: () => "chat-long-test",
    });

    const chatLong = longStore.createChat();
    const longText = "This is a very long message that definitely exceeds fifty characters in total length when typed out";
    longStore.appendMessage(chatLong.id, {
      role: "user",
      content: longText,
    });

    const retrievedLong = longStore.getChat(chatLong.id);
    expect(retrievedLong?.title).toBe(`${longText.slice(0, 50).trimEnd()}…`);
    expect(retrievedLong?.title.length).toBe(`${longText.slice(0, 50).trimEnd()}…`.length);

    // Assistant message first does NOT set title
    const chatAssistant = longStore.createChat();
    longStore.appendMessage(chatAssistant.id, {
      role: "assistant",
      content: "System prompt response",
    });
    expect(longStore.getChat(chatAssistant.id)?.title).toBe("New chat");
  });

  test("title rule matches web whitespace and 50-character boundaries", () => {
    let id = 0;
    const store = createBbffChatStore({ storage: createMemoryStorage(), now: () => 1, newId: () => `web-title-${++id}` });
    const exact = store.createChat();
    store.appendMessage(exact.id, { role: "user", content: `  ${"x".repeat(25)}   ${"y".repeat(24)}  ` });
    expect(store.getChat(exact.id)?.title).toBe(`${"x".repeat(25)} ${"y".repeat(24)}`);
    const long = store.createChat();
    store.appendMessage(long.id, { role: "user", content: `${"x".repeat(49)}   y` });
    expect(store.getChat(long.id)?.title).toBe(`${"x".repeat(49)}…`);
    const empty = store.createChat();
    store.appendMessage(empty.id, { role: "user", content: "   \n  " });
    expect(store.getChat(empty.id)?.title).toBe("New chat");
  });

  test("delete removes both chat and index keys", () => {
    const memory = createMemoryStorage();
    const store = createBbffChatStore({
      storage: memory,
      newId: () => "del-123",
    });

    const chat = store.createChat();
    expect(memory.getItem("bbff.u.owner.chat.del-123")).not.toBeNull();
    expect(memory.getItem("bbff.u.owner.chat_index")).toContain("del-123");

    store.deleteChat(chat.id);

    expect(memory.getItem("bbff.u.owner.chat.del-123")).toBeNull();
    expect(store.getChat(chat.id)).toBeNull();
    expect(store.listChats()).toEqual([]);
  });

  test("eviction: creating 201st chat evicts the oldest by updatedAt and deletes its key", () => {
    const memory = createMemoryStorage();
    let clock = 1000;
    let idCounter = 1;

    const store = createBbffChatStore({
      storage: memory,
      now: () => clock++,
      newId: () => `c-${idCounter++}`,
    });

    for (let i = 1; i <= 200; i++) {
      const chat = store.createChat();
      store.setChatSyncSummary(chat.id, { syncedVersion: `${chat.updatedAt}:` });
    }

    expect(store.listChats().length).toBe(200);
    expect(memory.getItem("bbff.u.owner.chat.c-1")).not.toBeNull();

    // Create 201st chat
    const chat201 = store.createChat();
    expect(chat201.id).toBe("c-201");

    const chats = store.listChats();
    expect(chats.length).toBe(200);
    expect(chats[0].id).toBe("c-201");

    // Oldest (c-1) was evicted
    expect(chats.some((c) => c.id === "c-1")).toBe(false);
    expect(memory.getItem("bbff.u.owner.chat.c-1")).toBeNull();
    expect(store.getChat("c-1")).toBeNull();
  });

  test("throwing storage returns empty on reads and does nothing on writes without throwing", () => {
    const throwingStorage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
      getItem() {
        throw new Error("Storage quota exceeded");
      },
      setItem() {
        throw new Error("Disk error");
      },
      removeItem() {
        throw new Error("Disk error");
      },
    };

    const store = createBbffChatStore({ storage: throwingStorage });

    expect(() => store.listChats()).not.toThrow();
    expect(store.listChats()).toEqual([]);

    expect(() => store.getChat("abc")).not.toThrow();
    expect(store.getChat("abc")).toBeNull();

    let created: BbffChat | undefined;
    expect(() => {
      created = store.createChat();
    }).not.toThrow();
    expect(created?.title).toBe("New chat");

    expect(() => {
      store.appendMessage("abc", { role: "user", content: "hi" });
    }).not.toThrow();

    expect(() => {
      store.deleteChat("abc");
    }).not.toThrow();
  });

  test("corrupt JSON in keys is treated as absent", () => {
    const memory = createMemoryStorage();
    memory.setItem("bbff.u.owner.chat_index", "corrupt-json-not-array{[[");
    memory.setItem("bbff.u.owner.chat.test-id", "corrupted-chat-content");

    const store = createBbffChatStore({ storage: memory });

    expect(store.listChats()).toEqual([]);
    expect(store.getChat("test-id")).toBeNull();
  });

  test("appendMessage on unknown chat returns null and writes nothing", () => {
    const memory = createMemoryStorage();
    const store = createBbffChatStore({ storage: memory });

    const result = store.appendMessage("non-existent-id", {
      role: "user",
      content: "Hello?",
    });

    expect(result).toBeNull();
    expect(memory.store.size).toBe(0);
  });
});

describe("bbff chat store: personas", () => {
  const PERSONA = "0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b";
  const OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

  // Exactly what the store wrote before personas existed.
  const OLD_INDEX = '[{"id":"old-1","title":"Old chat","createdAt":1000,"updatedAt":2000}]';
  const OLD_CHAT =
    '{"id":"old-1","title":"Old chat","createdAt":1000,"updatedAt":2000,"messages":[' +
    '{"id":"m1","role":"user","content":"hi","createdAt":1500},' +
    '{"id":"m2","role":"assistant","content":"hello","createdAt":2000}]}';

  test("an old-format stored chat loads unchanged and has no persona", () => {
    const memory = createMemoryStorage();
    memory.setItem("bbff.u.owner.chat_index", OLD_INDEX);
    memory.setItem("bbff.u.owner.chat.old-1", OLD_CHAT);
    const store = createBbffChatStore({ storage: memory, now: () => 3000, newId: () => "m3" });

    const chat = store.getChat("old-1");
    expect(chat).toEqual(JSON.parse(OLD_CHAT));
    expect(chatPersonaId(chat)).toBeNull();
    expect(store.listChats()).toEqual(JSON.parse(OLD_INDEX));
    expect(store.getLastPersona()).toBeNull();

    // Appending keeps the old shape: no persona field is invented.
    store.appendMessage("old-1", { role: "user", content: "again" });
    const after = JSON.parse(memory.getItem("bbff.u.owner.chat.old-1")!);
    expect(Object.keys(after).sort()).toEqual(["createdAt", "id", "messages", "title", "updatedAt"]);
    expect(after.messages).toHaveLength(3);
  });

  test("the persona is remembered per chat, survives appends, and can be cleared", () => {
    const memory = createMemoryStorage();
    let id = 0;
    const store = createBbffChatStore({ storage: memory, now: () => 5000, newId: () => `id-${++id}` });

    const withPersona = store.createChat({ bbffId: PERSONA });
    const without = store.createChat();
    expect(withPersona.bbffId).toBe(PERSONA);
    expect("bbffId" in without).toBe(false);

    store.appendMessage(withPersona.id, { role: "user", content: "hi" });
    expect(chatPersonaId(store.getChat(withPersona.id))).toBe(PERSONA);
    expect(chatPersonaId(store.getChat(without.id))).toBeNull();

    const index = memory.getItem("bbff.u.owner.chat_index");
    store.setChatPersona(without.id, OTHER);
    expect(chatPersonaId(store.getChat(without.id))).toBe(OTHER);
    expect(memory.getItem("bbff.u.owner.chat_index")).toBe(index); // not chat activity

    store.setChatPersona(withPersona.id, null);
    expect("bbffId" in store.getChat(withPersona.id)!).toBe(false);
    expect(store.setChatPersona("missing", PERSONA)).toBeNull();
  });

  test("non-UUID persona ids are never stored or returned", () => {
    const memory = createMemoryStorage();
    const store = createBbffChatStore({ storage: memory, newId: () => "c1" });
    const chat = store.createChat({ bbffId: "not-a-uuid" });
    expect("bbffId" in chat).toBe(false);

    memory.setItem("bbff.u.owner.chat.c1", JSON.stringify({ ...chat, bbffId: "<script>" }));
    expect(chatPersonaId(store.getChat("c1"))).toBeNull();

    memory.setItem("bbff.u.owner.last_persona", "garbage");
    expect(store.getLastPersona()).toBeNull();
  });

  test("last-used persona is stored and cleared", () => {
    const memory = createMemoryStorage();
    const store = createBbffChatStore({ storage: memory });
    store.setLastPersona(PERSONA);
    expect(store.getLastPersona()).toBe(PERSONA);
    store.setLastPersona(null);
    expect(store.getLastPersona()).toBeNull();
    expect(memory.store.has("bbff.u.owner.last_persona")).toBe(false);
  });
});
