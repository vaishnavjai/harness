import { describe, expect, test } from "bun:test";

import {
  type BbffChat,
  createBbffChatStore,
} from "../src/app/lib/bbff-chat-store";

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
    expect(retrievedLong?.title).toBe(`${longText.slice(0, 50)}...`);
    expect(retrievedLong?.title.length).toBe(53);

    // Assistant message first does NOT set title
    const chatAssistant = longStore.createChat();
    longStore.appendMessage(chatAssistant.id, {
      role: "assistant",
      content: "System prompt response",
    });
    expect(longStore.getChat(chatAssistant.id)?.title).toBe("New chat");
  });

  test("delete removes both chat and index keys", () => {
    const memory = createMemoryStorage();
    const store = createBbffChatStore({
      storage: memory,
      newId: () => "del-123",
    });

    const chat = store.createChat();
    expect(memory.getItem("bbff.chat.del-123")).not.toBeNull();
    expect(memory.getItem("bbff.chat_index")).toContain("del-123");

    store.deleteChat(chat.id);

    expect(memory.getItem("bbff.chat.del-123")).toBeNull();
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
      store.createChat();
    }

    expect(store.listChats().length).toBe(200);
    expect(memory.getItem("bbff.chat.c-1")).not.toBeNull();

    // Create 201st chat
    const chat201 = store.createChat();
    expect(chat201.id).toBe("c-201");

    const chats = store.listChats();
    expect(chats.length).toBe(200);
    expect(chats[0].id).toBe("c-201");

    // Oldest (c-1) was evicted
    expect(chats.some((c) => c.id === "c-1")).toBe(false);
    expect(memory.getItem("bbff.chat.c-1")).toBeNull();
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
    memory.setItem("bbff.chat_index", "corrupt-json-not-array{[[");
    memory.setItem("bbff.chat.test-id", "corrupted-chat-content");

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
