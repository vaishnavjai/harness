import { isBbffManagedBuild } from "./bbff-mode";
import { getBbffDataClient, type BbffDataClient } from "./bbff-data";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "./bbff-session";
import { createBbffChatStore, type BbffChat, type BbffMessage } from "./bbff-chat-store";
import { isSupabaseConfigured, readSupabaseConfig } from "./supabase-config";

type CloudChat = { id: string; title: string; created_at: string; updated_at: string; bbff_id: string | null };
type CloudMessage = { id: string; role: "user" | "assistant"; content: string; created_at: string };
type SyncState = { synced: Record<string, string>; deleted: string[] };
const STATE_KEY = "bbff.sync_state";
const locks = new Map<string, Promise<void>>();

function state(): SyncState {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STATE_KEY) ?? "{}");
    if (typeof value === "object" && value !== null) {
      const candidate = value as Partial<SyncState>;
      return { synced: candidate.synced ?? {}, deleted: candidate.deleted ?? [] };
    }
  } catch { /* unavailable or malformed local storage */ }
  return { synced: {}, deleted: [] };
}
function save(value: SyncState): void {
  try { window.localStorage.setItem(STATE_KEY, JSON.stringify(value)); } catch { /* best effort */ }
}
function date(value: string): number { return Date.parse(value); }
function cloudChat(chat: BbffChat): Record<string, unknown> {
  return { id: chat.id, title: chat.title, bbff_id: chat.bbffId ?? null, created_at: new Date(chat.createdAt).toISOString() };
}
function cloudMessage(chatId: string, owner: string, message: BbffMessage): Record<string, unknown> {
  return { id: message.id, chat_id: chatId, user_id: owner, role: message.role, content: message.content, created_at: new Date(message.createdAt).toISOString() };
}

export function createBbffChatSync(options?: { store?: ReturnType<typeof createBbffChatStore>; client?: BbffDataClient; tokenProvider?: AccessTokenProvider; enabled?: () => boolean }) {
  const store = options?.store ?? createBbffChatStore();
  const client = options?.client ?? getBbffDataClient();
  const tokens = options?.tokenProvider ?? getSharedAccessTokenProvider();
  async function userId(): Promise<string | null> {
    if (!(options?.enabled?.() ?? isBbffManagedBuild()) || !isSupabaseConfigured(readSupabaseConfig())) return null;
    const session = await tokens.getSession();
    return session?.user?.id ?? null;
  }
  async function withLock(id: string, action: () => Promise<void>): Promise<void> {
    const prior = locks.get(id) ?? Promise.resolve();
    const next = prior.catch(() => {}).then(action);
    locks.set(id, next);
    try { await next; } finally { if (locks.get(id) === next) locks.delete(id); }
  }
  async function syncChat(id: string): Promise<void> {
    try {
      const owner = await userId();
      const chat = store.getChat(id);
      if (!owner || !chat) return;
      await withLock(id, async () => {
        const current = store.getChat(id);
        if (!current) return;
        const syncState = state();
        const localVersion = `${current.updatedAt}:${current.bbffId ?? ""}`;
        if (syncState.synced[id] === localVersion) return;
        const existing = await client.maybeSingle("chats", { columns: "id", filters: { id: { eq: id }, user_id: { eq: owner } } });
        if (!existing) await client.insert("chats", { ...cloudChat(current), user_id: owner });
        const ordered = current.messages.slice().sort((a, b) => a.createdAt - b.createdAt);
        const firstAssistant = ordered.findIndex((message) => message.role === "assistant");
        const beforeTitle = (firstAssistant < 0 ? ordered : ordered.slice(0, firstAssistant)).map((message) => cloudMessage(id, owner, message));
        const afterTitle = (firstAssistant < 0 ? [] : ordered.slice(firstAssistant)).map((message) => cloudMessage(id, owner, message));
        for (let offset = 0; offset < beforeTitle.length; offset += 100) {
          await client.upsert("messages", beforeTitle.slice(offset, offset + 100), { onConflict: "id", ignoreDuplicates: true });
        }
        await client.update("chats", { title: current.title, bbff_id: current.bbffId ?? null }, { filters: { id: { eq: id }, user_id: { eq: owner } } });
        for (let offset = 0; offset < afterTitle.length; offset += 100) {
          await client.upsert("messages", afterTitle.slice(offset, offset + 100), { onConflict: "id", ignoreDuplicates: true });
        }
        syncState.synced[id] = localVersion;
        save(syncState);
      });
    } catch { /* local chat remains authoritative; retry on next reconcile */ }
  }
  async function reconcile(): Promise<void> {
    try {
      const owner = await userId();
      if (!owner) return;
      const syncState = state();
      for (const id of syncState.deleted) {
        try {
          await client.delete("messages", { filters: { chat_id: { eq: id }, user_id: { eq: owner } } });
          await client.delete("chats", { filters: { id: { eq: id }, user_id: { eq: owner } } });
          syncState.deleted = syncState.deleted.filter((item) => item !== id);
          delete syncState.synced[id]; save(syncState);
        } catch { /* retry tombstone later */ }
      }
      for (const summary of store.listChats()) if (store.getChat(summary.id)?.messages.length) await syncChat(summary.id);
    } catch { /* cloud failures never affect local chat */ }
  }
  async function pull(): Promise<void> {
    try {
      const owner = await userId();
      if (!owner) return;
      const rows = await client.select<CloudChat>("chats", { columns: "id,title,created_at,updated_at,bbff_id", filters: { user_id: { eq: owner } }, order: { column: "updated_at", ascending: false }, limit: 200 });
      const known = new Set(rows.map((row) => row.id));
      for (const row of rows) {
        const existing = store.getChat(row.id);
        const remote: BbffChat = { id: row.id, title: row.title, createdAt: date(row.created_at), updatedAt: date(row.updated_at), messages: [], ...(row.bbff_id ? { bbffId: row.bbff_id } : {}) };
        if (!existing) store.importChat(remote);
        else if (remote.updatedAt > existing.updatedAt) store.importChat({ ...existing, title: remote.title, updatedAt: remote.updatedAt, ...(remote.bbffId ? { bbffId: remote.bbffId } : {}) });
        await fetchMessages(row.id);
      }
      const syncState = state();
      if (rows.length < 200) for (const summary of store.listChats()) {
        if (syncState.synced[summary.id] !== undefined && !known.has(summary.id) && (store.getChat(summary.id)?.updatedAt ?? 0) <= Number(syncState.synced[summary.id].split(":", 1)[0])) store.deleteChat(summary.id);
      }
      await reconcile();
    } catch { /* cloud failures never affect local chat */ }
  }
  async function fetchMessages(id: string): Promise<void> {
    try {
      if (!(await userId())) return;
      const all: BbffMessage[] = [];
      for (let from = 0; ; from += 1000) {
        const page = await client.select<CloudMessage>("messages", { columns: "id,role,content,created_at", filters: { chat_id: { eq: id }, role: { in: ["user", "assistant"] } }, order: { column: "created_at", ascending: true }, range: { from, to: from + 999 } });
        all.push(...page.map((message) => ({ id: message.id, role: message.role, content: message.content, createdAt: date(message.created_at) })));
        if (page.length < 1000) break;
      }
      const chat = store.getChat(id);
      if (chat) store.mergeMessages(id, all);
    } catch { /* cached messages remain available */ }
  }
  function markDeleted(id: string): void {
    const current = state(); current.deleted = [...new Set([...current.deleted, id])]; save(current);
    void reconcile();
  }
  return { syncChat, reconcile, pull, fetchMessages, markDeleted };
}

export const bbffChatSync = createBbffChatSync();
