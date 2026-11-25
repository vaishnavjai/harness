/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createBbffChatStore } from "./bbff-user-store";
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
        storeFor: () => store,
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
        storeFor: () => store,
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
        storeFor: () => store,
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

describe("bbff-chat-send: persona", () => {
  const PERSONA = "0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b";
  const originalFetch = globalThis.fetch;
  let requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  let replies: Array<() => Response> = [];

  beforeEach(() => {
    requests = [];
    replies = [];
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      const next = replies.shift();
      return next ? next() : new Response(createFakeNdjsonStream(0), { status: 200 });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function mountHook(store: ReturnType<typeof createBbffChatStore>, extra?: { chatId?: string; onPersonaMissing?: () => void }) {
    const ref: { current: UseBbffChatResult } = { current: null as unknown as UseBbffChatResult };
    function TestHarness() {
      ref.current = useBbffChat({ storeFor: () => store, tokenProvider: createFakeTokenProvider(), ...extra });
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
    return {
      ref,
      async send(text: string) {
        await act(async () => {
          await ref.current.sendMessage(text);
        });
      },
      async unmount() {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      },
    };
  }

  test("without a persona the request body is exactly { message, sessionId } as before", async () => {
    const store = createBbffChatStore({ storage: mockStorage() });
    const hook = await mountHook(store);
    expect(hook.ref.current.personaId).toBeNull();
    await hook.send("hi");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://example.test/functions/v1/bbff-n8n-chat");
    expect(requests[0]!.body).toEqual({ message: "hi", sessionId: hook.ref.current.currentChatId });
    expect("bbffId" in store.getChat(hook.ref.current.currentChatId!)!).toBe(false);
    await hook.unmount();
  });

  test("a chosen persona is sent as bbffId only, remembered on the chat, and preselected for the next new chat", async () => {
    const store = createBbffChatStore({ storage: mockStorage() });
    const hook = await mountHook(store);
    await act(async () => {
      hook.ref.current.selectPersona(PERSONA);
    });
    await hook.send("hello coach");

    const chatId = hook.ref.current.currentChatId!;
    expect(Object.keys(requests[0]!.body).sort()).toEqual(["bbffId", "message", "sessionId"]);
    expect(requests[0]!.body).toEqual({ message: "hello coach", sessionId: chatId, bbffId: PERSONA });
    expect(store.getChat(chatId)!.bbffId).toBe(PERSONA);
    expect(store.getChat(chatId)!.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(store.getLastPersona()).toBe(PERSONA);

    // A new chat starts on the last-used persona.
    await act(async () => {
      hook.ref.current.newChat();
    });
    expect(hook.ref.current.personaId).toBe(PERSONA);

    // An existing chat without a persona shows none, and sends none.
    const plain = store.createChat();
    await act(async () => {
      hook.ref.current.selectChat(plain.id);
    });
    expect(hook.ref.current.personaId).toBeNull();
    await hook.send("plain question");
    expect(requests[1]!.body).toEqual({ message: "plain question", sessionId: plain.id });

    // Going back to the persona chat restores its persona.
    await act(async () => {
      hook.ref.current.selectChat(chatId);
    });
    expect(hook.ref.current.personaId).toBe(PERSONA);
    await hook.unmount();
  });

  test("an old-format stored chat opens with no persona and sends no bbffId", async () => {
    const storage = mockStorage();
    storage.setItem("bbff.u.owner.chat_index", '[{"id":"old-1","title":"Old","createdAt":1,"updatedAt":2}]');
    storage.setItem(
      "bbff.u.owner.chat.old-1",
      '{"id":"old-1","title":"Old","createdAt":1,"updatedAt":2,"messages":[{"id":"m1","role":"user","content":"hi","createdAt":1}]}',
    );
    storage.setItem("bbff.u.owner.last_persona", PERSONA);
    const store = createBbffChatStore({ storage });
    const hook = await mountHook(store, { chatId: "old-1" });
    expect(hook.ref.current.personaId).toBeNull();
    expect(hook.ref.current.messages.map((m) => m.content)).toEqual(["hi"]);
    await hook.send("follow-up");
    expect(requests[0]!.body).toEqual({ message: "follow-up", sessionId: "old-1" });
    await hook.unmount();
  });

  test("persona_not_found clears the selection, keeps the typed message, says so in one line, and retry sends without it", async () => {
    const store = createBbffChatStore({ storage: mockStorage() });
    let missing = 0;
    const hook = await mountHook(store, { onPersonaMissing: () => missing++ });
    await act(async () => {
      hook.ref.current.selectPersona(PERSONA);
    });
    replies.push(() => new Response('{"error":"persona_not_found"}', { status: 404 }));
    await hook.send("my long typed question");

    const chatId = hook.ref.current.currentChatId!;
    expect(requests[0]!.body.bbffId).toBe(PERSONA);
    expect(hook.ref.current.personaId).toBeNull();
    expect(store.getChat(chatId)!.bbffId).toBeUndefined();
    expect(store.getLastPersona()).toBeNull();
    expect(missing).toBe(1);
    expect(hook.ref.current.error?.text).toBe(
      "That BBFF no longer exists, so this chat now uses no persona. Try again to resend your message.",
    );
    expect(hook.ref.current.messages.map((m) => [m.role, m.content])).toEqual([["user", "my long typed question"]]);
    expect(store.getChat(chatId)!.messages.map((m) => m.content)).toEqual(["my long typed question"]);

    await act(async () => {
      await hook.ref.current.retryLast();
    });
    expect(requests[1]!.body).toEqual({ message: "my long typed question", sessionId: chatId });
    expect(hook.ref.current.error).toBeNull();
    expect(hook.ref.current.messages.at(-1)?.content).toBe("Hello there");
    await hook.unmount();
  });
});
