import { describe, expect, test } from "bun:test";
import { adoptLegacyChats, bbffUserKey, createBbffChatStore as createUserStore } from "../src/app/lib/bbff-chat-store";

function enumerableStorage() {
  const values = new Map<string, string>();
  return {
    values,
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

function seedLegacy(storage: ReturnType<typeof enumerableStorage>) {
  const chat = { id: "old", title: "Old", createdAt: 1, updatedAt: 2, messages: [{ id: "m1", role: "user", content: "hi", createdAt: 1 }] };
  storage.setItem("bbff.chat_index", JSON.stringify([{ id: "old", title: "Old", createdAt: 1, updatedAt: 2 }]));
  storage.setItem("bbff.chat.old", JSON.stringify(chat));
  storage.setItem("bbff.last_persona", "11111111-1111-4111-8111-111111111111");
  storage.setItem("bbff.sync_state", JSON.stringify({ synced: {}, deleted: [], localOnly: {} }));
}

describe("per-user chat store", () => {
  test("keys are namespaced by the user id and nothing is written outside the namespace", () => {
    const storage = enumerableStorage();
    const store = createUserStore({ storage, userId: "alice", newId: () => "c1" });
    store.createChat();
    store.appendMessage("c1", { role: "user", content: "hello" });
    store.setLastPersona("11111111-1111-4111-8111-111111111111");
    expect([...storage.values.keys()].sort()).toEqual([
      bbffUserKey("alice", "chat.c1"),
      bbffUserKey("alice", "chat_index"),
      bbffUserKey("alice", "last_persona"),
    ]);
    expect(bbffUserKey("alice", "chat_index")).toBe("bbff.u.alice.chat_index");
  });

  test("without a user the store lists nothing and refuses every write", () => {
    const storage = enumerableStorage();
    for (const userId of [null, undefined, ""]) {
      const store = createUserStore({ storage, userId });
      expect(store.listChats()).toEqual([]);
      expect(store.createChat()).toBeNull();
      expect(store.setLastPersona("11111111-1111-4111-8111-111111111111")).toBe(false);
      expect(store.importChat({ id: "x", title: "x", createdAt: 1, updatedAt: 1, messages: [] })).toBe(false);
      expect(store.appendMessage("x", { role: "user", content: "no" })).toBeNull();
    }
    expect(storage.values.size).toBe(0);
  });

  test("two users on one storage never see each other's chats or persona", () => {
    const storage = enumerableStorage();
    const alice = createUserStore({ storage, userId: "alice", newId: () => "a-chat" });
    const bob = createUserStore({ storage, userId: "bob", newId: () => "b-chat" });
    alice.createChat();
    alice.appendMessage("a-chat", { role: "user", content: "alice secret" });
    alice.setLastPersona("11111111-1111-4111-8111-111111111111");
    expect(bob.listChats()).toEqual([]);
    expect(bob.getChat("a-chat")).toBeNull();
    expect(bob.getLastPersona()).toBeNull();
    bob.createChat();
    expect(alice.listChats().map((chat) => chat.id)).toEqual(["a-chat"]);
    expect(bob.listChats().map((chat) => chat.id)).toEqual(["b-chat"]);
  });

  test("a store opened again for the same user shows the chats of the earlier one", () => {
    const storage = enumerableStorage();
    const first = createUserStore({ storage, userId: "alice", newId: () => "c1" });
    first.createChat();
    expect(createUserStore({ storage, userId: "alice" }).listChats().map((chat) => chat.id)).toEqual(["c1"]);
    expect(createUserStore({ storage, userId: null }).listChats()).toEqual([]);
  });
});

describe("legacy chat adoption", () => {
  test("the first user to sign in receives the legacy chats, persona and sync state, and the legacy keys are gone", () => {
    const storage = enumerableStorage();
    seedLegacy(storage);
    expect(adoptLegacyChats(storage, "alice")).toBe(true);
    const alice = createUserStore({ storage, userId: "alice" });
    expect(alice.listChats().map((chat) => chat.id)).toEqual(["old"]);
    expect(alice.getChat("old")?.messages.map((message) => message.content)).toEqual(["hi"]);
    expect(alice.getLastPersona()).toBe("11111111-1111-4111-8111-111111111111");
    expect(storage.getItem(bbffUserKey("alice", "sync_state"))).not.toBeNull();
    expect(storage.getItem("bbff.legacy_owner")).toBe("alice");
    expect([...storage.values.keys()].filter((key) => /^bbff\.(chat|last_persona|sync_state)/.test(key))).toEqual([]);
  });

  test("a second user receives nothing", () => {
    const storage = enumerableStorage();
    seedLegacy(storage);
    adoptLegacyChats(storage, "alice");
    expect(adoptLegacyChats(storage, "bob")).toBe(false);
    const bob = createUserStore({ storage, userId: "bob" });
    expect(bob.listChats()).toEqual([]);
    expect(bob.getLastPersona()).toBeNull();
    expect(storage.getItem("bbff.legacy_owner")).toBe("alice");
  });

  test("a user who signs in while another user's adoption is unfinished receives nothing", () => {
    const storage = enumerableStorage();
    seedLegacy(storage);
    storage.setItem("bbff.legacy_owner", "alice");
    expect(adoptLegacyChats(storage, "bob")).toBe(false);
    expect(storage.getItem("bbff.chat.old")).not.toBeNull();
    expect(createUserStore({ storage, userId: "bob" }).listChats()).toEqual([]);
  });

  test("running it twice is a no-op", () => {
    const storage = enumerableStorage();
    seedLegacy(storage);
    adoptLegacyChats(storage, "alice");
    const snapshot = JSON.stringify([...storage.values.entries()].sort());
    expect(adoptLegacyChats(storage, "alice")).toBe(false);
    expect(JSON.stringify([...storage.values.entries()].sort())).toBe(snapshot);
  });

  test("with no legacy data nothing is written and no marker is set", () => {
    const storage = enumerableStorage();
    expect(adoptLegacyChats(storage, "alice")).toBe(false);
    expect(storage.values.size).toBe(0);
  });

  test("a move that stopped halfway is finished by the same user without duplicates", () => {
    const storage = enumerableStorage();
    seedLegacy(storage);
    storage.setItem("bbff.legacy_owner", "alice");
    storage.setItem(bbffUserKey("alice", "chat_index"), storage.getItem("bbff.chat_index")!);
    expect(adoptLegacyChats(storage, "alice")).toBe(true);
    const alice = createUserStore({ storage, userId: "alice" });
    expect(alice.listChats().map((chat) => chat.id)).toEqual(["old"]);
    expect(alice.getChat("old")?.messages).toHaveLength(1);
    expect([...storage.values.keys()].filter((key) => /^bbff\.(chat|last_persona|sync_state)/.test(key))).toEqual([]);
  });

  test("a legacy copy is never removed before its copy exists", () => {
    const storage = enumerableStorage();
    seedLegacy(storage);
    const failing = Object.assign(Object.create(storage), {
      setItem: (key: string, value: string) => {
        if (key === bbffUserKey("alice", "chat.old")) throw new Error("quota");
        storage.setItem(key, value);
      },
    }) as typeof storage;
    expect(adoptLegacyChats(failing, "alice")).toBe(false);
    expect(storage.getItem("bbff.chat.old")).not.toBeNull();
    expect(adoptLegacyChats(storage, "alice")).toBe(true);
    expect(createUserStore({ storage, userId: "alice" }).getChat("old")?.messages).toHaveLength(1);
  });
});
