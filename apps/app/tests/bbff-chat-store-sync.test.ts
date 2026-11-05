import { describe, expect, test } from "bun:test";
import { createBbffChatStore, type BbffChat } from "../src/app/lib/bbff-chat-store";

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
});
