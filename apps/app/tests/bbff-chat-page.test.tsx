/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalProvider } from "../src/react-app/kernel/local-provider";
import { BbffChatPage } from "../src/react-app/domains/bbff-chat/bbff-chat-page";
import { createBbffChatStore } from "./bbff-user-store";
import { createAccessTokenProvider } from "../src/app/lib/bbff-session";

describe("BbffChatPage rendering", () => {
  const mockStorage = () => {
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
  };

  test("renders empty state when there are no messages", () => {
    const store = createBbffChatStore({ storage: mockStorage() });
    const markup = renderToStaticMarkup(
      <LocalProvider><BbffChatPage
        chatOptions={{
          storeFor: () => store,
          tokenProvider: createAccessTokenProvider({
            readSession: async () => null,
          }),
        }}
      /></LocalProvider>,
    );

    expect(markup).toContain("What&#x27;s on your mind today?");
    expect(markup).toContain("bbff-empty-state");
  });

  test("renders user and assistant messages in order", () => {
    const storage = mockStorage();
    const store = createBbffChatStore({ storage });
    const chat = store.createChat();
    store.appendMessage(chat.id, { role: "user", content: "What is 2 + 2?" });
    store.appendMessage(chat.id, { role: "assistant", content: "2 + 2 = 4" });

    const markup = renderToStaticMarkup(
      <LocalProvider><BbffChatPage
        chatId={chat.id}
        chatOptions={{
          storeFor: () => store,
          tokenProvider: createAccessTokenProvider({
            readSession: async () => null,
          }),
        }}
      /></LocalProvider>,
    );

    expect(markup).toContain("What is 2 + 2?");
    expect(markup).toContain("2 + 2 = 4");
    expect(markup).toContain("bbff-empty-state");
  });

  test("shows the history menu trigger with the current chat and lists past chats only when opened", () => {
    const storage = mockStorage();
    const store = createBbffChatStore({ storage });
    const chat1 = store.createChat();
    store.appendMessage(chat1.id, { role: "user", content: "First chat query" });
    const chat2 = store.createChat();
    store.appendMessage(chat2.id, { role: "user", content: "Second chat query" });

    const markup = renderToStaticMarkup(
      <LocalProvider><BbffChatPage
        chatId={chat2.id}
        chatOptions={{
          storeFor: () => store,
          tokenProvider: createAccessTokenProvider({
            readSession: async () => null,
          }),
        }}
      /></LocalProvider>,
    );

    expect(markup).toContain("bbff-chat-history");
    expect(markup).toContain("Second chat query");
    expect(markup).not.toContain("First chat query");
    expect(markup).not.toContain("Delete this chat");
  });
});
