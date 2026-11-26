// Live row changes from Supabase Realtime for the signed-in BBFF user.
//
// Speaks the Phoenix channel protocol (vsn 1.0.0, JSON objects) over one shared
// WebSocket: `phx_join` with a `postgres_changes` config and the user's access
// token, `heartbeat` on the `phoenix` topic every 25 s, `access_token` whenever
// the token provider hands out a new session, and `phx_leave` on unsubscribe.
// Lost sockets and failed joins retry with exponential backoff capped at 30 s. A channel's backoff
// resets only once the server confirms the subscription (`system` ok or a delivered change), not on
// the join reply, so a subscription the server keeps rejecting after an accepted join keeps backing off.
//
// NOT verified against the live service (no real project keys were used, and
// nothing here was run against a real server): the exact `phx_reply` and
// `system` payload shapes, the `postgres_changes` message shape
// (`payload.data.{type, record, old_record}`), whether record values arrive
// already typed, and how the server reacts to an `access_token` message carrying
// an expired token. The tests drive a fake socket that follows the documented
// shapes.

import { getSharedAccessTokenProvider, type AccessTokenProvider } from "./bbff-session";
import { isSupabaseConfigured, readSupabaseConfig, type SupabaseConfig } from "./supabase-config";

export type BbffRealtimeStatus = "connecting" | "live" | "lost";
export type BbffRealtimeEvent = "INSERT" | "UPDATE" | "DELETE";

export type BbffRealtimeChange = {
  eventType: BbffRealtimeEvent;
  schema: string;
  table: string;
  commitTimestamp: string | null;
  new: Record<string, unknown>;
  old: Record<string, unknown>;
};

export type BbffTableSubscription = {
  table: string;
  /** PostgREST-style filter, e.g. `user_id=eq.<id>`. */
  filter?: string;
  /** Defaults to every event. */
  events?: BbffRealtimeEvent[];
  onStatus?: (status: BbffRealtimeStatus) => void;
};

export type BbffWebSocketLike = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

export type BbffRealtimeDeps = {
  config?: SupabaseConfig;
  tokenProvider?: AccessTokenProvider;
  createWebSocket?: (url: string) => BbffWebSocketLike;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
};

export const HEARTBEAT_INTERVAL_MS = 25_000;
export const JOIN_TIMEOUT_MS = 10_000;
export const MAX_BACKOFF_MS = 30_000;

export function realtimeBackoffMs(attempt: number): number {
  return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, attempt));
}

export function realtimeSocketUrl(config: SupabaseConfig): string {
  const base = config.supabaseUrl.trim().replace(/\/+$/, "").replace(/^http/i, "ws");
  return `${base}/realtime/v1/websocket?apikey=${encodeURIComponent(config.supabaseAnonKey.trim())}&vsn=1.0.0`;
}

type Channel = {
  topic: string;
  spec: BbffTableSubscription;
  onChange: (change: BbffRealtimeChange) => void;
  status: BbffRealtimeStatus | null;
  joinRef: string | null;
  attempts: number;
  timer: unknown;
};

type Message = { topic?: unknown; event?: unknown; payload?: unknown; ref?: unknown };

export type BbffRealtimeClient = {
  subscribeToTable(spec: BbffTableSubscription, onChange: (change: BbffRealtimeChange) => void): () => void;
};

export function createBbffRealtimeClient(deps?: BbffRealtimeDeps): BbffRealtimeClient {
  const later = deps?.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const cancel = deps?.clearTimeout ?? ((handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  const openSocket = deps?.createWebSocket ?? ((url: string) => new WebSocket(url) as unknown as BbffWebSocketLike);
  const tokens = () => deps?.tokenProvider ?? getSharedAccessTokenProvider();

  const channels = new Map<string, Channel>();
  let socket: BbffWebSocketLike | null = null;
  let socketOpen = false;
  let connecting = false;
  let socketAttempts = 0;
  let reconnectTimer: unknown = null;
  let heartbeatTimer: unknown = null;
  let pendingHeartbeat: string | null = null;
  let token: string | null = null;
  let ref = 0;
  let unsubscribeTokens: (() => void) | null = null;

  const nextRef = () => String(++ref);

  function setStatus(channel: Channel, status: BbffRealtimeStatus) {
    if (channel.status === status) return;
    channel.status = status;
    try {
      channel.spec.onStatus?.(status);
    } catch {
      // A throwing status listener must not break the socket loop.
    }
  }

  function push(message: Record<string, unknown>) {
    if (!socket || !socketOpen) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // A failed send surfaces as a close; the reconnect path handles it.
    }
  }

  function clearChannelTimer(channel: Channel) {
    if (channel.timer !== null) cancel(channel.timer);
    channel.timer = null;
  }

  function join(channel: Channel) {
    clearChannelTimer(channel);
    if (!socketOpen || !channels.has(channel.topic)) return;
    setStatus(channel, "connecting");
    const events = channel.spec.events?.length ? channel.spec.events : ["*"];
    channel.joinRef = nextRef();
    push({
      topic: channel.topic,
      event: "phx_join",
      payload: {
        config: {
          broadcast: { ack: false, self: false },
          presence: { key: "" },
          postgres_changes: events.map((event) => ({
            event,
            schema: "public",
            table: channel.spec.table,
            ...(channel.spec.filter ? { filter: channel.spec.filter } : {}),
          })),
          private: false,
        },
        access_token: token,
      },
      ref: channel.joinRef,
      join_ref: channel.joinRef,
    });
    channel.timer = later(() => rejoinLater(channel), JOIN_TIMEOUT_MS);
  }

  function rejoinLater(channel: Channel) {
    clearChannelTimer(channel);
    channel.joinRef = null;
    if (!channels.has(channel.topic)) return;
    setStatus(channel, "lost");
    channel.timer = later(() => join(channel), realtimeBackoffMs(channel.attempts++));
  }

  function stopHeartbeat() {
    if (heartbeatTimer !== null) cancel(heartbeatTimer);
    heartbeatTimer = null;
    pendingHeartbeat = null;
  }

  function scheduleHeartbeat() {
    heartbeatTimer = later(() => {
      if (pendingHeartbeat) {
        // The previous heartbeat never came back: the socket is dead.
        dropSocket();
        return;
      }
      pendingHeartbeat = nextRef();
      push({ topic: "phoenix", event: "heartbeat", payload: {}, ref: pendingHeartbeat });
      scheduleHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  function closeSocket() {
    stopHeartbeat();
    const current = socket;
    socket = null;
    socketOpen = false;
    if (current) {
      current.onopen = current.onmessage = current.onclose = current.onerror = null;
      try {
        current.close(1000);
      } catch {
        // already closed
      }
    }
  }

  function scheduleReconnect() {
    if (reconnectTimer !== null || channels.size === 0) return;
    reconnectTimer = later(() => {
      reconnectTimer = null;
      void connect();
    }, realtimeBackoffMs(socketAttempts++));
  }

  /** The socket failed or closed: every channel is lost until a new socket rejoins it. */
  function dropSocket() {
    closeSocket();
    for (const channel of channels.values()) {
      clearChannelTimer(channel);
      channel.joinRef = null;
      setStatus(channel, "lost");
    }
    scheduleReconnect();
  }

  function handleMessage(raw: unknown) {
    let message: Message;
    try {
      message = JSON.parse(String(raw)) as Message;
    } catch {
      return;
    }
    const payload = (message.payload && typeof message.payload === "object" ? message.payload : {}) as Record<string, unknown>;
    if (message.topic === "phoenix") {
      if (message.event === "phx_reply" && message.ref === pendingHeartbeat) pendingHeartbeat = null;
      return;
    }
    const channel = typeof message.topic === "string" ? channels.get(message.topic) : undefined;
    if (!channel) return;

    switch (message.event) {
      case "phx_reply":
        if (message.ref !== channel.joinRef) return;
        if (payload.status === "ok") {
          clearChannelTimer(channel);
          socketAttempts = 0;
          setStatus(channel, "live");
        } else {
          rejoinLater(channel);
        }
        return;
      case "system":
        if (payload.status === "ok") channel.attempts = 0;
        else if (payload.status === "error") rejoinLater(channel);
        return;
      case "phx_error":
      case "phx_close":
        if (channel.joinRef) rejoinLater(channel);
        return;
      case "postgres_changes": {
        channel.attempts = 0;
        const data = (payload.data && typeof payload.data === "object" ? payload.data : {}) as Record<string, unknown>;
        const eventType = data.type;
        if (eventType !== "INSERT" && eventType !== "UPDATE" && eventType !== "DELETE") return;
        if (channel.spec.events?.length && !channel.spec.events.includes(eventType)) return;
        const record = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
        try {
          channel.onChange({
            eventType,
            schema: typeof data.schema === "string" ? data.schema : "public",
            table: typeof data.table === "string" ? data.table : channel.spec.table,
            commitTimestamp: typeof data.commit_timestamp === "string" ? data.commit_timestamp : null,
            new: record(data.record),
            old: record(data.old_record),
          });
        } catch {
          // A throwing change listener must not break the socket loop.
        }
        return;
      }
    }
  }

  async function connect() {
    if (socket || connecting || channels.size === 0) return;
    connecting = true;
    for (const channel of channels.values()) setStatus(channel, "connecting");
    let config: SupabaseConfig | null = null;
    try {
      config = deps?.config ?? readSupabaseConfig();
      token = isSupabaseConfigured(config) ? await tokens().getToken() : null;
    } catch {
      token = null;
    } finally {
      connecting = false;
    }
    if (channels.size === 0 || socket) return;
    if (!config || !isSupabaseConfigured(config) || !token) {
      dropSocket();
      return;
    }

    let next: BbffWebSocketLike;
    try {
      next = openSocket(realtimeSocketUrl(config));
    } catch {
      dropSocket();
      return;
    }
    socket = next;
    next.onopen = () => {
      if (socket !== next) return;
      socketOpen = true;
      scheduleHeartbeat();
      for (const channel of channels.values()) join(channel);
    };
    next.onmessage = (event) => {
      if (socket === next) handleMessage(event?.data);
    };
    next.onclose = next.onerror = () => {
      if (socket === next) dropSocket();
    };
  }

  function onSession(session: { accessToken: string } | null) {
    if (channels.size === 0) return;
    if (!session?.accessToken) {
      token = null;
      dropSocket();
      return;
    }
    token = session.accessToken;
    if (!socket) {
      // Signed in (again): try now instead of waiting out the backoff.
      if (reconnectTimer !== null) cancel(reconnectTimer);
      reconnectTimer = null;
      socketAttempts = 0;
      void connect();
      return;
    }
    for (const channel of channels.values()) {
      if (channel.joinRef) {
        push({ topic: channel.topic, event: "access_token", payload: { access_token: token }, ref: nextRef(), join_ref: channel.joinRef });
      }
    }
  }

  function subscribeToTable(spec: BbffTableSubscription, onChange: (change: BbffRealtimeChange) => void): () => void {
    const base = `realtime:public:${spec.table}`;
    let topic = base;
    for (let n = 2; channels.has(topic); n++) topic = `${base}:${n}`;
    const channel: Channel = { topic, spec, onChange, status: null, joinRef: null, attempts: 0, timer: null };
    channels.set(topic, channel);

    if (!unsubscribeTokens) {
      try {
        unsubscribeTokens = tokens().subscribe(onSession);
      } catch {
        unsubscribeTokens = null;
      }
    }
    if (socketOpen) {
      join(channel);
    } else if (reconnectTimer !== null) {
      // A retry is already scheduled; joining early would skip the backoff.
      setStatus(channel, "lost");
    } else {
      setStatus(channel, "connecting");
      void connect();
    }

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      clearChannelTimer(channel);
      if (channel.joinRef) {
        push({ topic, event: "phx_leave", payload: {}, ref: nextRef(), join_ref: channel.joinRef });
      }
      channels.delete(topic);
      if (channels.size > 0) return;
      closeSocket();
      if (reconnectTimer !== null) cancel(reconnectTimer);
      reconnectTimer = null;
      socketAttempts = 0;
      try {
        unsubscribeTokens?.();
      } catch {
        // ignore
      }
      unsubscribeTokens = null;
    };
  }

  return { subscribeToTable };
}

let sharedRealtimeClient: BbffRealtimeClient | null = null;

/**
 * Subscribes to row changes on `public.<table>` over the app's one shared
 * socket. Returns the unsubscribe function; `spec.onStatus` reports
 * `connecting` / `live` / `lost`. Never throws.
 */
export function subscribeToTable(
  spec: BbffTableSubscription,
  onChange: (change: BbffRealtimeChange) => void,
): () => void {
  try {
    if (!sharedRealtimeClient) sharedRealtimeClient = createBbffRealtimeClient();
    return sharedRealtimeClient.subscribeToTable(spec, onChange);
  } catch {
    try {
      spec.onStatus?.("lost");
    } catch {
      // ignore
    }
    return () => {};
  }
}
