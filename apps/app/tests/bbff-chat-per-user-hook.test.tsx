/** @jsxImportSource react */
import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createBbffChatStore } from "../src/app/lib/bbff-chat-store";
import { bbffChatSync } from "../src/app/lib/bbff-chat-sync";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { useBbffChat, type UseBbffChatResult } from "../src/react-app/domains/bbff-chat/use-bbff-chat";

const registered = typeof window === "undefined";
if (registered) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
Object.defineProperty(window, "__HARNESS_ELECTRON__", { configurable: true, value: { meta: { distribution: { supabaseUrl: "https://example.test", supabaseAnonKey: "fake-key" } } } });
afterAll(async () => { if (registered) await GlobalRegistrator.unregister(); });

function sessionOf(id: string): SupabaseSession {
  return { user: { id, email: `${id}@example.test` }, accessToken: `token-${id}`, refreshToken: "refresh", expiresAt: 9999999999 };
}

function accounts() {
  let session: SupabaseSession | null = null;
  const subscribers = new Set<(next: SupabaseSession | null) => void>();
  const tokenProvider: AccessTokenProvider = {
    getToken: async () => session?.accessToken ?? null,
    getSession: async () => session,
    setSession: async () => {},
    signOut: async () => {},
    subscribe: (callback) => { subscribers.add(callback); return () => { subscribers.delete(callback); }; },
  };
  return {
    tokenProvider,
    change(next: SupabaseSession | null) { session = next; for (const callback of subscribers) callback(next); },
  };
}

function seededStorage() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  for (const [userId, chatId, text] of [["alice", "alice-chat", "alice question"], ["bob", "bob-chat", "bob question"]] as const) {
    const store = createBbffChatStore({ storage, userId, newId: () => chatId });
    store.createChat();
    store.appendMessage(chatId, { role: "user", content: text });
  }
  return { storage, values };
}

describe("BBFF chat hook follows the signed-in user", () => {
  test("signing out empties the list, signing back in restores it, and another user sees only their own chats", async () => {
    const originalPull = bbffChatSync.pull;
    bbffChatSync.pull = async () => {};
    const { storage } = seededStorage();
    const { tokenProvider, change } = accounts();
    let result: UseBbffChatResult | null = null;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const storeFor = (userId: string | null) => createBbffChatStore({ storage, userId });
    function Probe() { result = useBbffChat({ storeFor, tokenProvider }); return null; }
    const ids = () => result?.chats.map((chat) => chat.id);
    try {
      await act(async () => { root.render(<Probe />); });
      expect(ids()).toEqual([]);
      await act(async () => { change(sessionOf("alice")); });
      expect(ids()).toEqual(["alice-chat"]);
      await act(async () => { change(null); });
      expect(ids()).toEqual([]);
      await act(async () => { change(sessionOf("alice")); });
      expect(ids()).toEqual(["alice-chat"]);
      await act(async () => { change(sessionOf("bob")); });
      expect(ids()).toEqual(["bob-chat"]);
    } finally {
      await act(async () => { root.unmount(); }); host.remove();
      bbffChatSync.pull = originalPull;
    }
  });

  test("the open chat is dropped when it does not belong to the user who signed in", async () => {
    const originalPull = bbffChatSync.pull;
    const originalFetch = bbffChatSync.fetchMessages;
    bbffChatSync.pull = async () => {};
    bbffChatSync.fetchMessages = async () => {};
    const { storage } = seededStorage();
    const { tokenProvider, change } = accounts();
    let result: UseBbffChatResult | null = null;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const storeFor = (userId: string | null) => createBbffChatStore({ storage, userId });
    function Probe() { result = useBbffChat({ storeFor, tokenProvider }); return null; }
    try {
      await act(async () => { root.render(<Probe />); });
      await act(async () => { change(sessionOf("alice")); });
      await act(async () => { result?.selectChat("alice-chat"); });
      expect(result?.currentChatId).toBe("alice-chat");
      expect(result?.messages.map((message) => message.content)).toEqual(["alice question"]);
      await act(async () => { change(sessionOf("bob")); });
      expect(result?.currentChatId).toBeNull();
      expect(result?.messages).toEqual([]);
      await act(async () => { change(sessionOf("alice")); });
      expect(result?.currentChatId).toBe("alice-chat");
      expect(result?.messages.map((message) => message.content)).toEqual(["alice question"]);
    } finally {
      await act(async () => { root.unmount(); }); host.remove();
      bbffChatSync.pull = originalPull; bbffChatSync.fetchMessages = originalFetch;
    }
  });

  test("a message is refused, not stored, when a token exists but no user is known", async () => {
    const { storage, values } = seededStorage();
    const tokenProvider: AccessTokenProvider = { getToken: async () => "token", getSession: async () => null, setSession: async () => {}, signOut: async () => {}, subscribe: () => () => {} };
    let result: UseBbffChatResult | null = null;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const storeFor = (userId: string | null) => createBbffChatStore({ storage, userId });
    function Probe() { result = useBbffChat({ storeFor, tokenProvider }); return null; }
    const before = [...values.entries()];
    try {
      await act(async () => { root.render(<Probe />); });
      await act(async () => { await result?.sendMessage("hello"); });
      expect(result?.currentChatId).toBeNull();
      expect(result?.error?.needsSignIn).toBe(true);
      expect([...values.entries()]).toEqual(before);
    } finally {
      await act(async () => { root.unmount(); }); host.remove();
    }
  });
});
