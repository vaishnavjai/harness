import { describe, expect, test } from "bun:test";
import {
  bbffChatReducer,
  createInitialBbffChatState,
  type BbffChatState,
} from "../src/react-app/domains/bbff-chat/bbff-chat-state";
import type { BbffMessage } from "../src/app/lib/bbff-chat-store";
import type { BbffUiError } from "../src/app/lib/bbff-session";

describe("bbffChatReducer", () => {
  test("createInitialBbffChatState defaults", () => {
    const state = createInitialBbffChatState();
    expect(state.messages).toEqual([]);
    expect(state.streaming).toBe(false);
    expect(state.error).toBeNull();

    const initialMessages: BbffMessage[] = [
      { id: "1", role: "user", content: "Hi", createdAt: 100 },
      { id: "2", role: "assistant", content: "Hello", createdAt: 101 },
    ];
    const stateWithMessages = createInitialBbffChatState(initialMessages);
    expect(stateWithMessages.messages).toEqual(initialMessages);
  });

  test("send action adds user and empty assistant message, sets streaming to true and clears error", () => {
    const errorState: BbffChatState = {
      messages: [],
      streaming: false,
      error: { text: "Previous error", needsSignIn: false },
    };

    const nextState = bbffChatReducer(errorState, {
      type: "send",
      userMessage: "Hello assistant",
      userMessageId: "u-1",
      assistantMessageId: "a-1",
      now: 123456,
    });

    expect(nextState.streaming).toBe(true);
    expect(nextState.error).toBeNull();
    expect(nextState.messages).toHaveLength(2);
    expect(nextState.messages[0]).toEqual({
      id: "u-1",
      role: "user",
      content: "Hello assistant",
      createdAt: 123456,
    });
    expect(nextState.messages[1]).toEqual({
      id: "a-1",
      role: "assistant",
      content: "",
      createdAt: 123456,
    });
  });

  test("retry action adds assistant placeholder, sets streaming to true and clears error", () => {
    const errorState: BbffChatState = {
      messages: [{ id: "u-1", role: "user", content: "Original query", createdAt: 100 }],
      streaming: false,
      error: { text: "Failed to reach server", needsSignIn: false },
    };

    const nextState = bbffChatReducer(errorState, {
      type: "retry",
      assistantMessageId: "a-retry",
      now: 200,
    });

    expect(nextState.streaming).toBe(true);
    expect(nextState.error).toBeNull();
    expect(nextState.messages).toHaveLength(2);
    expect(nextState.messages[0].content).toBe("Original query");
    expect(nextState.messages[1]).toEqual({
      id: "a-retry",
      role: "assistant",
      content: "",
      createdAt: 200,
    });
  });

  test("item action appends text incrementally to last assistant message while streaming", () => {
    let state = bbffChatReducer(createInitialBbffChatState(), {
      type: "send",
      userMessage: "Question",
      assistantMessageId: "a-1",
    });

    state = bbffChatReducer(state, { type: "item", content: "Hello " });
    state = bbffChatReducer(state, { type: "item", content: "world!" });

    expect(state.messages[1].content).toBe("Hello world!");
    expect(state.streaming).toBe(true);
  });

  test("item action ignores items when not streaming or last message is not assistant", () => {
    const idleState: BbffChatState = {
      messages: [{ id: "1", role: "user", content: "Question", createdAt: 100 }],
      streaming: false,
      error: null,
    };

    const nextState = bbffChatReducer(idleState, { type: "item", content: "ignored" });
    expect(nextState).toBe(idleState);
  });

  test("done action sets streaming to false and removes empty assistant message", () => {
    let state = bbffChatReducer(createInitialBbffChatState(), {
      type: "send",
      userMessage: "Hello",
    });

    // Assistant message is empty:
    state = bbffChatReducer(state, { type: "done" });
    expect(state.streaming).toBe(false);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0].role).toBe("user");

    // When assistant message has content:
    state = bbffChatReducer(createInitialBbffChatState(), {
      type: "send",
      userMessage: "Hello",
    });
    state = bbffChatReducer(state, { type: "item", content: "Replied!" });
    state = bbffChatReducer(state, { type: "done" });
    expect(state.streaming).toBe(false);
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1].content).toBe("Replied!");
  });

  test("error action sets streaming false, sets error, keeps user message and cleans empty assistant message", () => {
    let state = bbffChatReducer(createInitialBbffChatState(), {
      type: "send",
      userMessage: "Send fails",
    });

    const error: BbffUiError = { text: "Network error", needsSignIn: false };
    state = bbffChatReducer(state, { type: "error", error });

    expect(state.streaming).toBe(false);
    expect(state.error).toEqual(error);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0].content).toBe("Send fails");
  });

  test("stop action sets streaming false, clears error, and keeps received assistant content", () => {
    let state = bbffChatReducer(createInitialBbffChatState(), {
      type: "send",
      userMessage: "Write an essay",
    });
    state = bbffChatReducer(state, { type: "item", content: "First paragraph..." });
    state = bbffChatReducer(state, { type: "stop" });

    expect(state.streaming).toBe(false);
    expect(state.error).toBeNull();
    expect(state.messages).toHaveLength(2);
    expect(state.messages[1].content).toBe("First paragraph...");
  });

  test("load action sets messages and resets streaming/error", () => {
    const errorState: BbffChatState = {
      messages: [{ id: "1", role: "user", content: "old", createdAt: 1 }],
      streaming: true,
      error: { text: "err", needsSignIn: false },
    };

    const newMessages: BbffMessage[] = [
      { id: "10", role: "user", content: "Loaded user", createdAt: 200 },
      { id: "11", role: "assistant", content: "Loaded assistant", createdAt: 201 },
    ];

    const state = bbffChatReducer(errorState, { type: "load", messages: newMessages });
    expect(state.messages).toEqual(newMessages);
    expect(state.streaming).toBe(false);
    expect(state.error).toBeNull();
  });
});
