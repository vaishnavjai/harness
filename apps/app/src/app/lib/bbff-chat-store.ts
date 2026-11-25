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

const INDEX_KEY = "chat_index";
const CHAT_KEY_PREFIX = "chat.";
const LAST_PERSONA_KEY = "last_persona";
const MAX_CHATS = 200;
const USER_KEY_PREFIX = "bbff.u.";
const LEGACY_KEY_PREFIX = "bbff.";
const LEGACY_OWNER_KEY = "bbff.legacy_owner";
const LEGACY_FIXED_KEYS: readonly string[] = ["bbff.chat_index", "bbff.last_persona", "bbff.sync_state"];
const LEGACY_CHAT_KEY_PREFIX = "bbff.chat.";

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type EnumerableStorage = KeyValueStorage & Pick<Storage, "key" | "length">;

/** The storage key of one per-user value (`chat_index`, `chat.<id>`, `last_persona`, `sync_state`). */
export function bbffUserKey(userId: string, name: string): string {
  return `${USER_KEY_PREFIX}${userId}.${name}`;
}

function browserStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/** A view of `storage` that reads and writes only the keys of one user; null when there is no user or no storage. */
function userStorage(storage: KeyValueStorage | null, userId: string | null | undefined): KeyValueStorage | null {
  if (!storage || !userId) return null;
  return {
    getItem: (key) => storage.getItem(bbffUserKey(userId, key)),
    setItem: (key, value) => storage.setItem(bbffUserKey(userId, key), value),
    removeItem: (key) => storage.removeItem(bbffUserKey(userId, key)),
  };
}

/**
 * Moves the chat data stored before chats were per user into the namespace of the first user who signs in.
 * `bbff.legacy_owner` records that user and is written before anything moves; each legacy key is removed
 * only after its copy exists, so a run that stopped halfway is finished by the next run of the same user
 * and no other user ever receives the data. Returns whether any legacy key was handled.
 */
export function adoptLegacyChats(storage: EnumerableStorage, userId: string): boolean {
  try {
    const owner = storage.getItem(LEGACY_OWNER_KEY);
    if (owner !== null && owner !== userId) return false;
    const legacyKeys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key !== null && (LEGACY_FIXED_KEYS.includes(key) || key.startsWith(LEGACY_CHAT_KEY_PREFIX))) legacyKeys.push(key);
    }
    if (legacyKeys.length === 0) return false;
    if (owner === null) storage.setItem(LEGACY_OWNER_KEY, userId);
    for (const key of legacyKeys) {
      const target = bbffUserKey(userId, key.slice(LEGACY_KEY_PREFIX.length));
      const value = storage.getItem(key);
      if (value !== null && storage.getItem(target) === null) storage.setItem(target, value);
      storage.removeItem(key);
    }
    return true;
  } catch {
    return false;
  }
}

/** The store of one signed-in user over the browser storage, after that user has adopted any pre-existing chats. */
export function openBbffChatStore(userId: string | null): BbffChatStore {
  const storage = browserStorage();
  if (storage && userId) adoptLegacyChats(storage, userId);
  return createBbffChatStore({ userId });
}

function safeGetItem(
  storage: KeyValueStorage | null,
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
  storage: KeyValueStorage | null,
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
  storage: KeyValueStorage | null,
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
  storage: KeyValueStorage | null,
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
  storage: KeyValueStorage | null,
  summaries: BbffChatSummary[],
): boolean {
  return safeSetItem(storage, INDEX_KEY, JSON.stringify(summaries));
}

function readChat(
  storage: KeyValueStorage | null,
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
  storage: KeyValueStorage | null,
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

export type BbffChatStore = {
  listChats(): BbffChatSummary[];
  getChat(id: string): BbffChat | null;
  /** Null when there is no signed-in user: nothing is ever written outside a user's namespace. */
  createChat(opts?: { bbffId?: string | null }): BbffChat | null;
  appendMessage(
    chatId: string,
    message: Omit<BbffMessage, "id" | "createdAt"> & Partial<Pick<BbffMessage, "id" | "createdAt">>,
  ): BbffChat | null;
  deleteChat(id: string): void;
  setChatPersona(chatId: string, bbffId: string | null): BbffChat | null;
  getLastPersona(): string | null;
  /** False when the value was not stored (no signed-in user, or the storage refused it). */
  setLastPersona(bbffId: string | null): boolean;
  importChat(chat: BbffChat): boolean;
  mergeMessages(chatId: string, messages: BbffMessage[]): BbffChat | null;
  setChatSyncSummary(id: string, values: { hasMessages?: boolean; syncedVersion?: string }): void;
};

/** `userId` is the signed-in Supabase user; without one the store lists nothing and refuses every write. */
export function createBbffChatStore(opts?: {
  storage?: KeyValueStorage;
  userId?: string | null;
  now?: () => number;
  newId?: () => string;
}): BbffChatStore {
  const storage = userStorage(opts?.storage ?? browserStorage(), opts?.userId);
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

    createChat(createOpts?: { bbffId?: string | null }): BbffChat | null {
      if (!storage) return null;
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

    setLastPersona(bbffId: string | null): boolean {
      if (!storage) return false;
      if (isPersonaId(bbffId)) {
        return safeSetItem(storage, LAST_PERSONA_KEY, bbffId);
      }
      safeRemoveItem(storage, LAST_PERSONA_KEY);
      return true;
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
