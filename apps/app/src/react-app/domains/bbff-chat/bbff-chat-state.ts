import type { BbffMessage } from "@/app/lib/bbff-chat-store";
import type { BbffUiError } from "@/app/lib/bbff-session";

export type BbffChatState = {
  messages: BbffMessage[];
  streaming: boolean;
  error: BbffUiError | null;
};

export type BbffChatAction =
  | {
      type: "send";
      userMessage: string;
      userMessageId?: string;
      assistantMessageId?: string;
      now?: number;
    }
  | { type: "retry"; assistantMessageId?: string; now?: number }
  | { type: "item"; content: string }
  | { type: "done" }
  | { type: "error"; error: BbffUiError }
  | { type: "stop" }
  | { type: "load"; messages: BbffMessage[] };

export function createInitialBbffChatState(messages: BbffMessage[] = []): BbffChatState {
  return {
    messages,
    streaming: false,
    error: null,
  };
}

export function bbffChatReducer(state: BbffChatState, action: BbffChatAction): BbffChatState {
  switch (action.type) {
    case "send": {
      const now = action.now ?? Date.now();
      const userMsg: BbffMessage = {
        id:
          action.userMessageId ??
          (typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `user-${now}`),
        role: "user",
        content: action.userMessage,
        createdAt: now,
      };
      const assistantMsg: BbffMessage = {
        id:
          action.assistantMessageId ??
          (typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `assistant-${now}`),
        role: "assistant",
        content: "",
        createdAt: now,
      };
      return {
        ...state,
        messages: [...state.messages, userMsg, assistantMsg],
        streaming: true,
        error: null,
      };
    }

    case "retry": {
      const now = action.now ?? Date.now();
      const assistantMsg: BbffMessage = {
        id:
          action.assistantMessageId ??
          (typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `assistant-${now}`),
        role: "assistant",
        content: "",
        createdAt: now,
      };
      return {
        ...state,
        messages: [...state.messages, assistantMsg],
        streaming: true,
        error: null,
      };
    }

    case "item": {
      if (!state.streaming || state.messages.length === 0) {
        return state;
      }
      const lastIndex = state.messages.length - 1;
      const last = state.messages[lastIndex];
      if (last.role !== "assistant") {
        return state;
      }
      const updated: BbffMessage = {
        ...last,
        content: last.content + action.content,
      };
      const nextMessages = [...state.messages];
      nextMessages[lastIndex] = updated;
      return {
        ...state,
        messages: nextMessages,
      };
    }

    case "done": {
      const messages = [...state.messages];
      if (messages.length > 0) {
        const last = messages[messages.length - 1];
        if (last.role === "assistant" && last.content.length === 0) {
          messages.pop();
        }
      }
      return {
        ...state,
        messages,
        streaming: false,
      };
    }

    case "error": {
      const messages = [...state.messages];
      if (messages.length > 0) {
        const last = messages[messages.length - 1];
        if (last.role === "assistant" && last.content.length === 0) {
          messages.pop();
        }
      }
      return {
        ...state,
        messages,
        streaming: false,
        error: action.error,
      };
    }

    case "stop": {
      const messages = [...state.messages];
      if (messages.length > 0) {
        const last = messages[messages.length - 1];
        if (last.role === "assistant" && last.content.length === 0) {
          messages.pop();
        }
      }
      return {
        ...state,
        messages,
        streaming: false,
        error: null,
      };
    }

    case "load": {
      return {
        messages: action.messages,
        streaming: false,
        error: null,
      };
    }

    default:
      return state;
  }
}
