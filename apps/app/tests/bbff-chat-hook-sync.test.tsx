/** @jsxImportSource react */
import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createBbffChatStore } from "./bbff-user-store";
import { bbffChatSync } from "../src/app/lib/bbff-chat-sync";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { useBbffChat, type UseBbffChatResult } from "../src/react-app/domains/bbff-chat/use-bbff-chat";

const registered = typeof window === "undefined";
if (registered) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
Object.defineProperty(window, "__HARNESS_ELECTRON__", { configurable: true, value: { meta: { distribution: { supabaseUrl: "https://example.test", supabaseAnonKey: "fake-key" } } } });
afterAll(async () => { if (registered) await GlobalRegistrator.unregister(); });

describe("BBFF chat sync hook lifecycle", () => {
  test("signed-in mount pulls once, focus is throttled, and send does not await sync", async () => {
    const originalPull = bbffChatSync.pull;
    const originalSync = bbffChatSync.syncChat;
    const originalFetch = globalThis.fetch;
    let pulls = 0;
    bbffChatSync.pull = async () => { pulls += 1; };
    bbffChatSync.syncChat = () => new Promise<void>(() => {});
    globalThis.fetch = async () => new Response("{\"type\":\"end\"}\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
    const tokenProvider: AccessTokenProvider = {
      getToken: async () => "fake-token",
      getSession: async () => null,
      setSession: async () => {}, signOut: async () => {}, subscribe: (callback) => { const session: SupabaseSession = { user: { id: "owner", email: "test@example.test" }, accessToken: "fake-token", refreshToken: "refresh", expiresAt: 9999999999 }; callback(session); return () => {}; },
    };
    const values = new Map<string, string>();
    const store = createBbffChatStore({ storage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: (key) => { values.delete(key); } } });
    let result: UseBbffChatResult | null = null;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    function Probe() { result = useBbffChat({ storeFor: () => store, tokenProvider }); return null; }
    try {
      await act(async () => { root.render(<Probe />); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(result?.authStatus).toBe("signed_in");
      expect(pulls).toBe(1);
      await act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(pulls).toBe(1);
      await act(async () => { await result?.sendMessage("hello"); });
      expect(result?.currentChatId).not.toBeNull();
    } finally {
      await act(async () => { root.unmount(); }); host.remove();
      bbffChatSync.pull = originalPull; bbffChatSync.syncChat = originalSync; globalThis.fetch = originalFetch;
    }
  });
});
