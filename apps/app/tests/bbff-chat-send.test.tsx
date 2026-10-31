/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createBbffChatStore } from "../src/app/lib/bbff-chat-store";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import { useBbffChat, type UseBbffChatResult } from "../src/react-app/domains/bbff-chat/use-bbff-chat";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) {
  GlobalRegistrator.register({ url: "http://localhost/" });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

(window as unknown as { __HARNESS_ELECTRON__: unknown }).__HARNESS_ELECTRON__ = {
  meta: {
    distribution: {
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "fake-key",
    },
  },
};

afterAll(async () => {
  if (registeredDom) {
    await GlobalRegistrator.unregister();
  }
});

function mockStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

function createFakeTokenProvider(): AccessTokenProvider {
  return {
    getToken: async () => "test-token",
    getSession: async () => null,
    setSession: async () => {},
    signOut: async () => {},
    subscribe: () => () => {},
  };
}

function createFakeNdjsonStream(delayMs = 20) {
  const encoder = new TextEncoder();
  let cancelled = false;
  return new ReadableStream({
    async start(controller) {
      if (cancelled) return;
      controller.enqueue(encoder.encode(JSON.stringify({ type: "item", content: "Hello" }) + "\n"));
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      if (cancelled) return;
      try {
        controller.enqueue(encoder.encode(JSON.stringify({ type: "item", content: " there" }) + "\n"));
        controller.enqueue(encoder.encode(JSON.stringify({ type: "end" }) + "\n"));
        controller.close();
      } catch {
        // Stream may have been closed or cancelled
      }
    },
    cancel() {
      cancelled = true;
    },
  });
}

describe("bbff-chat-send", () => {
  let capturedSignals: (AbortSignal | undefined)[] = [];
  let fetchCallCount = 0;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    capturedSignals = [];
    fetchCallCount = 0;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      fetchCallCount++;
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      capturedSignals.push(signal);
      return new Response(createFakeNdjsonStream(20), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("Test 1: the first message of a new chat is not cancelled and completes streaming", async () => {
    const store = createBbffChatStore({ storage: mockStorage() });
    const tokenProvider = createFakeTokenProvider();
    const createdChatIds: string[] = [];

    let hookResult!: UseBbffChatResult;
    function TestHarness() {
      hookResult = useBbffChat({
        store,
        tokenProvider,
        onChatCreated: (id) => {
          createdChatIds.push(id);
        },
      });
      return null;
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<TestHarness />);
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    let sendPromise!: Promise<void>;
    await act(async () => {
      sendPromise = hookResult.sendMessage("hi");
      await new Promise((r) => setTimeout(r, 5));
    });

    await act(async () => {
      await sendPromise;
    });

    expect(fetchCallCount).toBe(1);
    expect(capturedSignals[0]?.aborted).toBe(false);
    expect(hookResult.messages.length).toBeGreaterThanOrEqual(2);
    const lastMsg = hookResult.messages[hookResult.messages.length - 1];
    expect(lastMsg?.role).toBe("assistant");
    expect(lastMsg?.content).toBe("Hello there");
    expect(hookResult.streaming).toBe(false);
    expect(hookResult.error).toBeNull();
    expect(createdChatIds.length).toBe(1);

    const createdId = createdChatIds[0];
    const stored = store.getChat(createdId);
    expect(stored?.messages.length).toBe(2);
    expect(stored?.messages.map((m) => ({ role: m.role, content: m.content }))).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "Hello there" },
    ]);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test("Test 2 (regression guard): sending a second message on the same hook instance succeeds and stores 4 messages", async () => {
    const store = createBbffChatStore({ storage: mockStorage() });
    const tokenProvider = createFakeTokenProvider();
    const createdChatIds: string[] = [];

    let hookResult!: UseBbffChatResult;
    function TestHarness() {
      hookResult = useBbffChat({
        store,
        tokenProvider,
        onChatCreated: (id) => {
          createdChatIds.push(id);
        },
      });
      return null;
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<TestHarness />);
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    // Send first message
    let sendPromise1!: Promise<void>;
    await act(async () => {
      sendPromise1 = hookResult.sendMessage("hi");
      await new Promise((r) => setTimeout(r, 5));
    });

    await act(async () => {
      await sendPromise1;
    });

    // Send second message on the same hook instance
    let sendPromise2!: Promise<void>;
    await act(async () => {
      sendPromise2 = hookResult.sendMessage("again");
      await new Promise((r) => setTimeout(r, 5));
    });

    await act(async () => {
      await sendPromise2;
    });

    expect(fetchCallCount).toBe(2);
    expect(capturedSignals[1]?.aborted).toBe(false);
    expect(hookResult.streaming).toBe(false);
    expect(hookResult.error).toBeNull();

    const createdId = createdChatIds[0];
    const stored = store.getChat(createdId);
    expect(stored?.messages.length).toBe(4);
    expect(stored?.messages.map((m) => ({ role: m.role, content: m.content }))).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "Hello there" },
      { role: "user", content: "again" },
      { role: "assistant", content: "Hello there" },
    ]);
    expect(hookResult.messages.map((m) => ({ role: m.role, content: m.content }))).toEqual(
      stored!.messages.map((m) => ({ role: m.role, content: m.content })),
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test("Test 3: switching to another existing chat while a reply is streaming aborts the old request", async () => {
    const store = createBbffChatStore({ storage: mockStorage() });
    const tokenProvider = createFakeTokenProvider();
    const chat1 = store.createChat();
    const chat2 = store.createChat();
    store.appendMessage(chat2.id, { role: "user", content: "chat2 user" });
    store.appendMessage(chat2.id, { role: "assistant", content: "chat2 assistant" });

    let hookResult!: UseBbffChatResult;
    function TestHarness() {
      hookResult = useBbffChat({
        store,
        tokenProvider,
      });
      return null;
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<TestHarness />);
    });

    // Switch to chat1 first
    await act(async () => {
      hookResult.selectChat(chat1.id);
    });
    expect(hookResult.currentChatId).toBe(chat1.id);

    // Override fetch for this test to have a 50ms delay
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      fetchCallCount++;
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      capturedSignals.push(signal);
      return new Response(createFakeNdjsonStream(50), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    let sendPromise!: Promise<void>;
    await act(async () => {
      sendPromise = hookResult.sendMessage("chat1 first message");
      await new Promise((r) => setTimeout(r, 5));
    });

    expect(capturedSignals.length).toBe(1);
    const firstSignal = capturedSignals[0];
    expect(firstSignal).toBeDefined();

    // Switch to chat2 while chat1 request is streaming
    await act(async () => {
      hookResult.selectChat(chat2.id);
    });

    await act(async () => {
      await sendPromise.catch(() => {});
    });

    expect(firstSignal?.aborted).toBe(true);
    expect(hookResult.currentChatId).toBe(chat2.id);
    expect(hookResult.messages).toEqual(store.getChat(chat2.id)!.messages);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
