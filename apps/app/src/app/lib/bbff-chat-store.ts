import { isPersonaId } from "./bbff-personas";

export type BbffMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
};

export type BbffChat = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: BbffMessage[];
  /** Persona chosen for this chat. Absent in chats stored before personas existed (= no persona). */
  bbffId?: string;
};

/** The chat's persona id, or null when it has none (or the stored value is not a UUID). */
export function chatPersonaId(chat: BbffChat | null | undefined): string | null {
  const id = chat?.bbffId;
  return isPersonaId(id) ? id : null;
}

export type BbffChatSummary = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Cloud message count, used to list metadata-only imports without downloading their bodies. */
  hasMessages?: boolean;
  syncedVersion?: string;
};

export function bbffChatVersion(chat: Pick<BbffChat, "updatedAt" | "bbffId">): string {
  return `${chat.updatedAt}:${chat.bbffId ?? ""}`;
}

const INDEX_KEY = "bbff.chat_index";
const CHAT_KEY_PREFIX = "bbff.chat.";
const LAST_PERSONA_KEY = "bbff.last_persona";
const MAX_CHATS = 200;

function resolveStorage(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function safeGetItem(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
  key: string,
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
  key: string,
  value: string,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    // ignores write failures
    return false;
  }
}

function safeRemoveItem(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
  key: string,
): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignores write failures
  }
}

function readIndex(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
): BbffChatSummary[] {
  const raw = safeGetItem(storage, INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: BbffChatSummary[] = [];
    for (const item of parsed) {
      if (
        item
        && typeof item === "object"
        && typeof item.id === "string"
        && typeof item.title === "string"
        && typeof item.createdAt === "number"
        && typeof item.updatedAt === "number"
      ) {
        valid.push({
          id: item.id,
          title: item.title,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          ...(typeof item.hasMessages === "boolean" ? { hasMessages: item.hasMessages } : {}),
          ...(typeof item.syncedVersion === "string" ? { syncedVersion: item.syncedVersion } : {}),
        });
      }
    }
    return valid;
  } catch {
    return [];
  }
}

function writeIndex(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
  summaries: BbffChatSummary[],
): boolean {
  return safeSetItem(storage, INDEX_KEY, JSON.stringify(summaries));
}

function readChat(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
  id: string,
): BbffChat | null {
  const raw = safeGetItem(storage, `${CHAT_KEY_PREFIX}${id}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    if (
      typeof parsed.id !== "string"
      || typeof parsed.title !== "string"
      || typeof parsed.createdAt !== "number"
      || typeof parsed.updatedAt !== "number"
      || !Array.isArray(parsed.messages)
    ) {
      return null;
    }
    return parsed as BbffChat;
  } catch {
    return null;
  }
}

function writeChat(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
  chat: BbffChat,
): boolean {
  return safeSetItem(storage, `${CHAT_KEY_PREFIX}${chat.id}`, JSON.stringify(chat));
}

function formatTitle(content: string): string {
  const collapsed = content.trim().replace(/\s+/g, " ");
  if (collapsed.length > 50) {
    return `${collapsed.slice(0, 50).trimEnd()}…`;
  }
  return collapsed;
}

export function createBbffChatStore(opts?: {
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now?: () => number;
  newId?: () => string;
}): {
  listChats(): BbffChatSummary[];
  getChat(id: string): BbffChat | null;
  createChat(opts?: { bbffId?: string | null }): BbffChat;
  appendMessage(
    chatId: string,
    message: Omit<BbffMessage, "id" | "createdAt"> & Partial<Pick<BbffMessage, "id" | "createdAt">>,
  ): BbffChat | null;
  deleteChat(id: string): void;
  setChatPersona(chatId: string, bbffId: string | null): BbffChat | null;
  getLastPersona(): string | null;
  setLastPersona(bbffId: string | null): void;
  importChat(chat: BbffChat): boolean;
  mergeMessages(chatId: string, messages: BbffMessage[]): BbffChat | null;
  setChatSyncSummary(id: string, values: { hasMessages?: boolean; syncedVersion?: string }): void;
} {
  const storage = resolveStorage(opts?.storage);
  const now = opts?.now ?? (() => Date.now());
  const newId = opts?.newId ?? (() => crypto.randomUUID());

  return {
    listChats(): BbffChatSummary[] {
      const summaries = readIndex(storage);
      return summaries.slice().sort((a, b) => b.updatedAt - a.updatedAt);
    },

    getChat(id: string): BbffChat | null {
      return readChat(storage, id);
    },

    createChat(createOpts?: { bbffId?: string | null }): BbffChat {
      const id = newId();
      const timestamp = now();
      const bbffId = createOpts?.bbffId;
      const chat: BbffChat = {
        id,
        title: "New chat",
        createdAt: timestamp,
        updatedAt: timestamp,
        messages: [],
        ...(isPersonaId(bbffId) ? { bbffId } : {}),
      };

      const summary: BbffChatSummary = {
        id,
        title: "New chat",
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      const summaries = readIndex(storage).filter((s) => s.id !== id);
      summaries.push(summary);
      summaries.sort((a, b) => b.updatedAt - a.updatedAt);

      while (summaries.length > MAX_CHATS) {
        const evictedIndex = summaries.findLastIndex((summary) => summary.syncedVersion !== undefined && summary.syncedVersion === (readChat(storage, summary.id) ? bbffChatVersion(readChat(storage, summary.id)!) : ""));
        if (evictedIndex < 0) break;
        const [evicted] = summaries.splice(evictedIndex, 1);
        if (evicted) {
          safeRemoveItem(storage, `${CHAT_KEY_PREFIX}${evicted.id}`);
        }
      }

      writeIndex(storage, summaries);
      writeChat(storage, chat);

      return chat;
    },

    appendMessage(
      chatId: string,
      message: Omit<BbffMessage, "id" | "createdAt"> & Partial<Pick<BbffMessage, "id" | "createdAt">>,
    ): BbffChat | null {
      const chat = readChat(storage, chatId);
      if (!chat) {
        return null;
      }

      const msgId = message.id ?? newId();
      const msgCreatedAt = message.createdAt ?? now();
      const fullMessage: BbffMessage = {
        id: msgId,
        role: message.role,
        content: message.content,
        createdAt: msgCreatedAt,
      };

      chat.messages.push(fullMessage);
      const updateTimestamp = now();
      chat.updatedAt = updateTimestamp;

      if (chat.title === "New chat" && message.role === "user") {
        const titleCandidate = formatTitle(message.content);
        if (titleCandidate.length > 0) {
          chat.title = titleCandidate;
        }
      }

      writeChat(storage, chat);

      const summaries = readIndex(storage);
      const summary = summaries.find((s) => s.id === chatId);
      if (summary) {
        summary.updatedAt = updateTimestamp;
        summary.title = chat.title;
        summary.hasMessages = (chat.messages.length > 0) || summary.hasMessages;
      } else {
        summaries.push({
          id: chat.id,
          title: chat.title,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
        });
      }
      summaries.sort((a, b) => b.updatedAt - a.updatedAt);
      writeIndex(storage, summaries);

      return chat;
    },

    deleteChat(id: string): void {
      safeRemoveItem(storage, `${CHAT_KEY_PREFIX}${id}`);
      const summaries = readIndex(storage).filter((s) => s.id !== id);
      writeIndex(storage, summaries);
    },

    /** Picking a persona is not chat activity, so `updatedAt` and the index stay as they are. */
    setChatPersona(chatId: string, bbffId: string | null): BbffChat | null {
      const chat = readChat(storage, chatId);
      if (!chat) return null;
      if (isPersonaId(bbffId)) {
        chat.bbffId = bbffId;
      } else {
        delete chat.bbffId;
      }
      writeChat(storage, chat);
      return chat;
    },

    getLastPersona(): string | null {
      const raw = safeGetItem(storage, LAST_PERSONA_KEY);
      return isPersonaId(raw) ? raw : null;
    },

    setLastPersona(bbffId: string | null): void {
      if (isPersonaId(bbffId)) {
        safeSetItem(storage, LAST_PERSONA_KEY, bbffId);
      } else {
        safeRemoveItem(storage, LAST_PERSONA_KEY);
      }
    },

    importChat(chat: BbffChat): boolean {
      const summaries = readIndex(storage).filter((item) => item.id !== chat.id);
      const previous = readIndex(storage).find((item) => item.id === chat.id);
      summaries.push({ id: chat.id, title: chat.title, createdAt: chat.createdAt, updatedAt: chat.updatedAt, hasMessages: (chat.messages.length > 0) || previous?.hasMessages, ...(previous?.syncedVersion ? { syncedVersion: previous.syncedVersion } : {}) });
      summaries.sort((a, b) => b.updatedAt - a.updatedAt);
      while (summaries.length > MAX_CHATS) {
        const evictedIndex = summaries.findLastIndex((summary) => summary.syncedVersion !== undefined && summary.syncedVersion === (readChat(storage, summary.id) ? bbffChatVersion(readChat(storage, summary.id)!) : ""));
        if (evictedIndex < 0) break;
        const [evicted] = summaries.splice(evictedIndex, 1);
        if (evicted) safeRemoveItem(storage, `${CHAT_KEY_PREFIX}${evicted.id}`);
      }
      const chatWritten = writeChat(storage, chat);
      if (!chatWritten) return false;
      if (!writeIndex(storage, summaries)) return false;
      return readChat(storage, chat.id)?.id === chat.id;
    },

    mergeMessages(chatId: string, messages: BbffMessage[]): BbffChat | null {
      const chat = readChat(storage, chatId);
      if (!chat) return null;
      const byId = new Map(chat.messages.map((message) => [message.id, message]));
      for (const message of messages) byId.set(message.id, message);
      chat.messages = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
      if (!writeChat(storage, chat)) return null;
      return chat;
    },

    setChatSyncSummary(id: string, values: { hasMessages?: boolean; syncedVersion?: string }): void {
      const summaries = readIndex(storage);
      const summary = summaries.find((item) => item.id === id);
      if (!summary) return;
      if (values.hasMessages !== undefined) summary.hasMessages = values.hasMessages;
      if (values.syncedVersion !== undefined) summary.syncedVersion = values.syncedVersion;
      writeIndex(storage, summaries);
    },
  };
}
