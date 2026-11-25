import { isBbffManagedBuild } from "./bbff-mode";
import { getBbffDataClient, type BbffDataClient } from "./bbff-data";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "./bbff-session";
import { bbffChatVersion, bbffUserKey, openBbffChatStore, type BbffChat, type BbffChatStore, type BbffMessage } from "./bbff-chat-store";
import { isSupabaseConfigured, readSupabaseConfig } from "./supabase-config";

type CloudChat = { id: string; title: string; created_at: string; updated_at: string; bbff_id: string | null; messages?: { count: number }[] };
type CloudMessage = { id: string; role: "user" | "assistant"; content: string; created_at: string };
type Synced = { localVersion: string; remoteUpdatedAt: string; title?: string; bbffId?: string | null };
type SyncState = { synced: Record<string, Synced>; deleted: string[]; localOnly: Record<string, string[]> };
const locks = new Map<string, Promise<void>>();
const pullsInFlight = new Map<string, Promise<void>>();

function stateKey(owner: string): string { return bbffUserKey(owner, "sync_state"); }
function state(owner: string): SyncState {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(stateKey(owner)) ?? "{}");
    if (typeof value === "object" && value !== null) {
      const candidate = value as Partial<SyncState>;
      const synced: Record<string, Synced> = {};
      if (candidate.synced && typeof candidate.synced === "object") {
        for (const [id, item] of Object.entries(candidate.synced)) {
          if (typeof item === "string") synced[id] = { localVersion: item, remoteUpdatedAt: "" };
          else if (item && typeof item === "object" && typeof item.localVersion === "string" && typeof item.remoteUpdatedAt === "string") synced[id] = item;
        }
      }
      return { synced, deleted: Array.isArray(candidate.deleted) ? candidate.deleted : [], localOnly: candidate.localOnly ?? {} };
    }
  } catch { /* unavailable or malformed storage */ }
  return { synced: {}, deleted: [], localOnly: {} };
}
function save(owner: string, value: SyncState): boolean {
  try { window.localStorage.setItem(stateKey(owner), JSON.stringify(value)); return true; } catch { return false; }
}
function date(value: string): number { return Date.parse(value); }
function cloudChat(chat: BbffChat): Record<string, unknown> {
  return { id: chat.id, title: chat.title, bbff_id: chat.bbffId ?? null, created_at: new Date(chat.createdAt).toISOString() };
}
function cloudMessage(chatId: string, owner: string, message: BbffMessage): Record<string, unknown> {
  return { id: message.id, chat_id: chatId, user_id: owner, role: message.role, content: message.content, created_at: new Date(message.createdAt).toISOString() };
}

export function createBbffChatSync(options?: { storeFor?: (userId: string) => BbffChatStore; client?: BbffDataClient; tokenProvider?: AccessTokenProvider; enabled?: () => boolean; configured?: () => boolean }) {
  const storeFor = options?.storeFor ?? openBbffChatStore;
  let opened: { owner: string; store: BbffChatStore } | null = null;
  function storeOf(owner: string): BbffChatStore {
    if (opened?.owner !== owner) opened = { owner, store: storeFor(owner) };
    return opened.store;
  }
  const client = options?.client ?? getBbffDataClient();
  const tokens = options?.tokenProvider ?? getSharedAccessTokenProvider();
  async function userId(): Promise<string | null> {
    if (!(options?.enabled?.() ?? isBbffManagedBuild()) || !(options?.configured?.() ?? isSupabaseConfigured(readSupabaseConfig()))) return null;
    const session = await tokens.getSession();
    return session?.user?.id ?? null;
  }
  async function withLock(owner: string, id: string, action: () => Promise<void>): Promise<void> {
    const key = `${owner}:${id}`;
    const prior = locks.get(key) ?? Promise.resolve();
    const next = prior.catch(() => {}).then(action);
    locks.set(key, next);
    try { await next; } finally { if (locks.get(key) === next) locks.delete(key); }
  }
  async function syncChat(id: string): Promise<void> {
    const owner = await userId();
    if (owner) await syncFor(owner, id);
  }
  async function syncFor(owner: string, id: string): Promise<void> {
    const store = storeOf(owner);
    try {
      await withLock(owner, id, async () => {
        const chat = store.getChat(id);
        if (!chat || chat.messages.length === 0) return;
        const syncState = state(owner);
        const localVersion = bbffChatVersion(chat);
        const prior = syncState.synced[id];
        if (prior?.localVersion === localVersion) return;
        const existing = await client.maybeSingle("chats", { columns: "id", filters: { id: { eq: id }, user_id: { eq: owner } } });
        if (!existing) await client.insert("chats", { ...cloudChat(chat), user_id: owner });
        const omitted = new Set(syncState.localOnly[id] ?? []);
        const messages = chat.messages.filter((message) => !omitted.has(message.id)).sort((a, b) => a.createdAt - b.createdAt);
        const ordered = messages.filter((message) => message.role === "user");
        const assistants = messages.filter((message) => message.role === "assistant");
        for (let offset = 0; offset < ordered.length; offset += 100) await client.upsert("messages", ordered.slice(offset, offset + 100).map((message) => cloudMessage(id, owner, message)), { onConflict: "id", ignoreDuplicates: true });
        if (!prior || chat.title !== prior.title || (chat.bbffId ?? null) !== (prior.bbffId ?? null)) {
          await client.update("chats", { title: chat.title, bbff_id: chat.bbffId ?? null }, { filters: { id: { eq: id }, user_id: { eq: owner } } });
        }
        for (let offset = 0; offset < assistants.length; offset += 100) await client.upsert("messages", assistants.slice(offset, offset + 100).map((message) => cloudMessage(id, owner, message)), { onConflict: "id", ignoreDuplicates: true });
        syncState.synced[id] = { localVersion, remoteUpdatedAt: prior?.remoteUpdatedAt ?? "", title: chat.title, bbffId: chat.bbffId ?? null };
        if (save(owner, syncState)) store.setChatSyncSummary(id, { hasMessages: true, syncedVersion: localVersion });
      });
    } catch { /* local data remains authoritative; retry later */ }
  }
  async function reconcile(): Promise<void> {
    const owner = await userId();
    if (owner) await reconcileFor(owner);
  }
  async function reconcileFor(owner: string): Promise<void> {
    const store = storeOf(owner);
    try {
      const syncState = state(owner);
      for (const id of syncState.deleted) {
        try {
          await client.delete("chats", { filters: { id: { eq: id }, user_id: { eq: owner } } });
          syncState.deleted = syncState.deleted.filter((item) => item !== id);
          delete syncState.synced[id];
          save(owner, syncState);
        } catch { /* retain tombstone and retry */ }
      }
      for (const summary of store.listChats()) if (store.getChat(summary.id)?.messages.length) await syncFor(owner, summary.id);
    } catch { /* local chat remains authoritative */ }
  }
  async function pull(): Promise<void> {
    const owner = await userId();
    if (!owner) return;
    const running = pullsInFlight.get(owner);
    if (running) return running;
    const store = storeOf(owner);
    const pulling = (async () => {
      try {
        const syncState = state(owner);
        const rows = await client.select<CloudChat>("chats", { columns: "id,title,created_at,updated_at,bbff_id,messages(count)", filters: { user_id: { eq: owner } }, order: { column: "updated_at", ascending: false }, limit: 200 });
        const known = new Set(rows.map((row) => row.id));
        for (const id of [...syncState.deleted]) if (!known.has(id)) {
          syncState.deleted = syncState.deleted.filter((item) => item !== id);
          delete syncState.synced[id];
        }
        for (const row of rows) {
          if (syncState.deleted.includes(row.id)) continue;
          const count = row.messages?.[0]?.count ?? 0;
          const existing = store.getChat(row.id);
          const imported: BbffChat = existing
            ? { ...existing, title: row.title, createdAt: date(row.created_at), updatedAt: date(row.updated_at), ...(row.bbff_id ? { bbffId: row.bbff_id } : {}) }
            : { id: row.id, title: row.title, createdAt: date(row.created_at), updatedAt: date(row.updated_at), messages: [], ...(row.bbff_id ? { bbffId: row.bbff_id } : {}) };
          const previous = syncState.synced[row.id];
          const cloudChanged = previous?.remoteUpdatedAt !== row.updated_at;
          // Do not overwrite unsynced local metadata with server-clock comparisons.
          const importedOkay = !existing || (previous !== undefined && cloudChanged && previous.localVersion === bbffChatVersion(existing)) ? store.importChat(imported) : true;
          if (!importedOkay) continue;
          store.setChatSyncSummary(row.id, { hasMessages: count > 0 || (existing?.messages.length ?? 0) > 0 });
          if ((existing?.messages.length ?? 0) > 0 && cloudChanged) await fetchFor(owner, row.id);
          const current = store.getChat(row.id);
          if (current && save(owner, { ...syncState, synced: { ...syncState.synced, [row.id]: { localVersion: bbffChatVersion(current), remoteUpdatedAt: row.updated_at } } })) {
            syncState.synced[row.id] = { localVersion: bbffChatVersion(current), remoteUpdatedAt: row.updated_at, title: row.title, bbffId: row.bbff_id };
            store.setChatSyncSummary(row.id, { syncedVersion: bbffChatVersion(current) });
          }
        }
        if (rows.length < 200) for (const summary of store.listChats()) {
          const sync = syncState.synced[summary.id];
          const local = store.getChat(summary.id);
          if (sync && !known.has(summary.id) && local && sync.localVersion === bbffChatVersion(local)) store.deleteChat(summary.id);
        }
        save(owner, syncState);
        await reconcileFor(owner);
      } catch { /* cloud failures never affect local chat */ }
    })().finally(() => { pullsInFlight.delete(owner); });
    pullsInFlight.set(owner, pulling);
    return pulling;
  }
  async function fetchMessages(id: string): Promise<void> {
    const owner = await userId();
    if (owner) await fetchFor(owner, id);
  }
  async function fetchFor(owner: string, id: string): Promise<void> {
    const store = storeOf(owner);
    try {
      const all: BbffMessage[] = [];
      for (let from = 0; ; from += 1000) {
        const page = await client.select<CloudMessage>("messages", { columns: "id,role,content,created_at", filters: { chat_id: { eq: id }, role: { in: ["user", "assistant"] } }, order: { column: "created_at", ascending: true }, range: { from, to: from + 999 } });
        all.push(...page.map((message) => ({ id: message.id, role: message.role, content: message.content, createdAt: date(message.created_at) })));
        if (page.length < 1000) break;
      }
      const chat = store.getChat(id);
      if (chat) {
        store.mergeMessages(id, all);
        const current = store.getChat(id);
        if (current?.messages.length === (chat.messages.length + all.filter((message) => !chat.messages.some((local) => local.id === message.id)).length)) {
          store.setChatSyncSummary(id, { hasMessages: current.messages.length > 0, syncedVersion: bbffChatVersion(current) });
          const syncState = state(owner);
          const prior = syncState.synced[id];
          if (prior) { prior.localVersion = bbffChatVersion(current); save(owner, syncState); }
        }
      }
    } catch { /* cached messages remain available */ }
  }
  function markDeleted(owner: string, id: string): void {
    const current = state(owner); current.deleted = [...new Set([...current.deleted, id])]; save(owner, current);
    void reconcile();
  }
  function markLocalOnly(owner: string, id: string, messageId: string): void {
    const current = state(owner); current.localOnly[id] = [...new Set([...(current.localOnly[id] ?? []), messageId])]; save(owner, current);
  }
  return { syncChat, reconcile, pull, fetchMessages, markDeleted, markLocalOnly };
}

export const bbffChatSync = createBbffChatSync();
