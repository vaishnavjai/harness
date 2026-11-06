// Data client for the signed-in BBFF user. Every request carries the user's
// own access token, so row-level security decides what it can read or write.
// The anon key is only ever sent as `apikey`, never as the bearer.

import { getSharedAccessTokenProvider, type AccessTokenProvider } from "./bbff-session";
import { refreshSession } from "./supabase-auth";
import { isSupabaseConfigured, readSupabaseConfig, type SupabaseConfig } from "./supabase-config";

export type BbffDataErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "server"
  | "network"
  | "bad_request"
  | "not_configured";

export class BbffDataError extends Error {
  kind: BbffDataErrorKind;
  status?: number;

  constructor(kind: BbffDataErrorKind, status?: number, message?: string) {
    super(message ?? `BBFF data error: ${kind}${status ? ` (${status})` : ""}`);
    this.name = "BbffDataError";
    this.kind = kind;
    this.status = status;
  }
}

export function bbffDataErrorKindForStatus(status: number): BbffDataErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server";
  return "bad_request";
}

export type BbffScalar = string | number | boolean;

/** PostgREST filters for one column; several operators on one column are ANDed. */
export type BbffColumnFilter = {
  eq?: BbffScalar;
  neq?: BbffScalar;
  in?: BbffScalar[];
  gte?: BbffScalar;
  lte?: BbffScalar;
  gt?: BbffScalar;
  lt?: BbffScalar;
  is?: null | boolean;
  isNot?: null | boolean;
  not?: {
    is?: null | boolean;
    eq?: BbffScalar;
    in?: BbffScalar[];
  };
};

export type BbffFilters = Record<string, BbffColumnFilter>;

export type BbffOrder = { column: string; ascending?: boolean };

export type BbffSelectOptions = {
  columns?: string | string[];
  filters?: BbffFilters;
  or?: string;
  order?: BbffOrder | BbffOrder[];
  limit?: number;
  /** Inclusive row range, e.g. `{ from: 0, to: 49 }` for the first 50 rows. Overrides `limit`. */
  range?: { from: number; to: number };
  signal?: AbortSignal;
};

export type BbffWriteOptions = { columns?: string | string[]; signal?: AbortSignal };
export type BbffFilteredWriteOptions = BbffWriteOptions & { filters: BbffFilters; or?: string };
export type BbffUpsertOptions = BbffWriteOptions & { onConflict?: string | string[]; ignoreDuplicates?: boolean };

export type BbffFunctionOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** `json` (default) parses the body; `response` hands back the raw Response for binary bodies. */
  responseType?: "json" | "response";
  signal?: AbortSignal;
};

type Row = Record<string, unknown>;

export type BbffDataClient = {
  select<T = Row>(table: string, options?: BbffSelectOptions): Promise<T[]>;
  maybeSingle<T = Row>(table: string, options?: BbffSelectOptions): Promise<T | null>;
  single<T = Row>(table: string, options?: BbffSelectOptions): Promise<T>;
  insert<T = Row>(table: string, rows: Row | Row[], options?: BbffWriteOptions): Promise<T[]>;
  update<T = Row>(table: string, values: Row, options: BbffFilteredWriteOptions): Promise<T[]>;
  delete<T = Row>(table: string, options: BbffFilteredWriteOptions): Promise<T[]>;
  upsert<T = Row>(table: string, rows: Row | Row[], options?: BbffUpsertOptions): Promise<T[]>;
  rpc<T = unknown>(name: string, args?: Row, options?: { signal?: AbortSignal }): Promise<T>;
  callFunction<T = unknown>(name: string, body?: unknown, options?: BbffFunctionOptions & { responseType?: "json" }): Promise<T>;
  callFunction(name: string, body: unknown, options: BbffFunctionOptions & { responseType: "response" }): Promise<Response>;
  /**
   * GET of a private storage object with the user's own token (same 401 refresh and error kinds as the
   * other calls). `path` must start with `/storage/v1/object/authenticated/` and be URL-encoded already.
   * The Response comes back unread.
   */
  download(path: string, options?: { signal?: AbortSignal }): Promise<Response>;
};

const STORAGE_DOWNLOAD_PREFIX = "/storage/v1/object/authenticated/";

export type BbffDataDeps = {
  fetchImpl?: typeof fetch;
  tokenProvider?: AccessTokenProvider;
  config?: SupabaseConfig;
  refresh?: typeof refreshSession;
};

const inFlightForcedRefresh = new WeakMap<AccessTokenProvider, Promise<string | null>>();

/**
 * Refreshes the session even though it has not expired yet, because the server
 * just rejected `staleToken`. Concurrent callers share one refresh. Returns the
 * new token, or null when the session cannot be renewed. The new session is
 * stored through the provider, so its subscribers (chat, realtime) see it too.
 */
export function forceRefreshAccessToken(
  provider: AccessTokenProvider,
  staleToken: string,
  options?: { refresh?: typeof refreshSession; config?: SupabaseConfig },
): Promise<string | null> {
  const existing = inFlightForcedRefresh.get(provider);
  if (existing) return existing;
  const refresh = options?.refresh ?? refreshSession;
  const pending = (async () => {
    try {
      const session = await provider.getSession();
      if (!session) return null;
      if (session.accessToken !== staleToken) return session.accessToken;
      const next = await refresh({
        refreshToken: session.refreshToken,
        ...(options?.config ? { config: options.config } : {}),
      });
      await provider.setSession(next);
      return next.accessToken;
    } catch {
      return null;
    }
  })().finally(() => {
    inFlightForcedRefresh.delete(provider);
  });
  inFlightForcedRefresh.set(provider, pending);
  return pending;
}

const NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

function checkName(name: string, what: string): string {
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
    throw new BbffDataError("bad_request", undefined, `Invalid ${what} name.`);
  }
  return name;
}

function list(value: string | string[] | undefined): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.join(",") : value;
}

function quoteListValue(value: BbffScalar): string {
  if (typeof value !== "string") return String(value);
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function appendFilters(params: URLSearchParams, filters: BbffFilters | undefined): number {
  let count = 0;
  for (const [column, filter] of Object.entries(filters ?? {})) {
    if (!filter) continue;
    if (filter.eq !== undefined) { params.append(column, `eq.${filter.eq}`); count++; }
    if (filter.neq !== undefined) { params.append(column, `neq.${filter.neq}`); count++; }
    if (filter.in !== undefined) { params.append(column, `in.(${filter.in.map(quoteListValue).join(",")})`); count++; }
    if (filter.gte !== undefined) { params.append(column, `gte.${filter.gte}`); count++; }
    if (filter.lte !== undefined) { params.append(column, `lte.${filter.lte}`); count++; }
    if (filter.gt !== undefined) { params.append(column, `gt.${filter.gt}`); count++; }
    if (filter.lt !== undefined) { params.append(column, `lt.${filter.lt}`); count++; }
    if (filter.is !== undefined) { params.append(column, `is.${filter.is}`); count++; }
    if (filter.isNot !== undefined) { params.append(column, `not.is.${filter.isNot}`); count++; }
    if (filter.not?.is !== undefined) { params.append(column, `not.is.${filter.not.is}`); count++; }
    if (filter.not?.eq !== undefined) { params.append(column, `not.eq.${filter.not.eq}`); count++; }
    if (filter.not?.in !== undefined) { params.append(column, `not.in.(${filter.not.in.map(quoteListValue).join(",")})`); count++; }
  }
  return count;
}

function appendOr(params: URLSearchParams, orExpr: string | undefined): number {
  if (!orExpr) return 0;
  const trimmed = orExpr.trim();
  if (!trimmed) return 0;
  const wrapped = trimmed.startsWith("(") && trimmed.endsWith(")") ? trimmed : `(${trimmed})`;
  params.append("or", wrapped);
  return 1;
}

function requireFilters(
  params: URLSearchParams,
  options: { filters?: BbffFilters; or?: string } | undefined,
  action: string,
) {
  let count = appendFilters(params, options?.filters);
  if (options?.or) count += appendOr(params, options.or);
  if (count === 0) {
    throw new BbffDataError("bad_request", undefined, `Refusing to ${action} without a filter.`);
  }
}

async function readJson(response: Response): Promise<unknown> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new BbffDataError("network", response.status);
  }
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new BbffDataError("server", response.status, "The server sent a response that is not JSON.");
  }
}

export type BbffAuthorizedRequest = { method: string; body?: string; prefer?: string; signal?: AbortSignal };

/**
 * Sends one request with the signed-in user's token and the anon `apikey`. On a 401 it forces
 * one token refresh and retries once. Every other status is handed back as a plain Response,
 * so the caller can read an error body. It throws only when the build is not configured, when
 * nobody is signed in, when the refresh after a 401 fails (`unauthorized`), and when the
 * request could not be sent (`network`). The data client and the voice calls share it, so the
 * refresh rule exists once.
 */
export function createBbffAuthorizedFetch(
  deps?: BbffDataDeps,
): (path: string, init: BbffAuthorizedRequest) => Promise<Response> {
  const fetchFn = (...args: Parameters<typeof fetch>) => (deps?.fetchImpl ?? globalThis.fetch)(...args);
  const provider = () => deps?.tokenProvider ?? getSharedAccessTokenProvider();

  function resolveConfig(): SupabaseConfig {
    const config = deps?.config ?? readSupabaseConfig();
    if (!isSupabaseConfigured(config)) {
      throw new BbffDataError("not_configured", undefined, "BBFF cloud is not configured in this build.");
    }
    return { supabaseUrl: config.supabaseUrl.trim().replace(/\/+$/, ""), supabaseAnonKey: config.supabaseAnonKey.trim() };
  }

  return async function authorizedFetch(path, init) {
    const config = resolveConfig();
    const tokens = provider();
    let token: string | null;
    try {
      token = await tokens.getToken();
    } catch {
      throw new BbffDataError("network");
    }
    if (!token) throw new BbffDataError("unauthorized", undefined, "Not signed in.");

    const attempt = async (bearer: string) => {
      const headers: Record<string, string> = {
        apikey: config.supabaseAnonKey,
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      };
      if (init.prefer) headers.Prefer = init.prefer;
      try {
        return await fetchFn(`${config.supabaseUrl}${path}`, {
          method: init.method,
          headers,
          ...(init.body !== undefined ? { body: init.body } : {}),
          ...(init.signal ? { signal: init.signal } : {}),
        });
      } catch {
        throw new BbffDataError("network");
      }
    };

    let response = await attempt(token);
    if (response.status === 401) {
      const fresh = await forceRefreshAccessToken(tokens, token, { refresh: deps?.refresh, config });
      if (!fresh) throw new BbffDataError("unauthorized", 401);
      response = await attempt(fresh);
    }
    return response;
  };
}

export function createBbffDataClient(deps?: BbffDataDeps): BbffDataClient {
  const authorizedFetch = createBbffAuthorizedFetch(deps);

  /** Sends one authenticated request; on 401 it forces one token refresh and retries once. */
  async function send(path: string, init: BbffAuthorizedRequest): Promise<Response> {
    const response = await authorizedFetch(path, init);
    if (!response.ok) {
      throw new BbffDataError(bbffDataErrorKindForStatus(response.status), response.status);
    }
    return response;
  }

  async function rows<T>(path: string, init: Parameters<typeof send>[1]): Promise<T[]> {
    const body = await readJson(await send(path, init));
    return Array.isArray(body) ? (body as T[]) : [];
  }

  function tablePath(table: string, params: URLSearchParams) {
    const query = params.toString();
    return `/rest/v1/${checkName(table, "table")}${query ? `?${query}` : ""}`;
  }

  function returning(options: BbffWriteOptions | undefined) {
    const params = new URLSearchParams();
    const columns = list(options?.columns);
    if (columns) params.set("select", columns);
    return params;
  }

  return {
    async select<T>(table: string, options?: BbffSelectOptions) {
      const params = new URLSearchParams();
      params.set("select", list(options?.columns) ?? "*");
      appendFilters(params, options?.filters);
      if (options?.or) appendOr(params, options.or);
      const order = options?.order ? ([] as BbffOrder[]).concat(options.order) : [];
      if (order.length > 0) {
        params.set("order", order.map((o) => `${o.column}.${o.ascending === false ? "desc" : "asc"}`).join(","));
      }
      if (options?.range) {
        params.set("offset", String(options.range.from));
        params.set("limit", String(options.range.to - options.range.from + 1));
      } else if (options?.limit !== undefined) {
        params.set("limit", String(options.limit));
      }
      return rows<T>(tablePath(table, params), { method: "GET", signal: options?.signal });
    },

    async maybeSingle<T>(table: string, options?: BbffSelectOptions) {
      const params = new URLSearchParams();
      params.set("select", list(options?.columns) ?? "*");
      appendFilters(params, options?.filters);
      if (options?.or) appendOr(params, options.or);
      const order = options?.order ? ([] as BbffOrder[]).concat(options.order) : [];
      if (order.length > 0) {
        params.set("order", order.map((o) => `${o.column}.${o.ascending === false ? "desc" : "asc"}`).join(","));
      }
      params.set("limit", "1");
      const listRows = await rows<T>(tablePath(table, params), { method: "GET", signal: options?.signal });
      return listRows[0] ?? null;
    },

    async single<T>(table: string, options?: BbffSelectOptions) {
      const params = new URLSearchParams();
      params.set("select", list(options?.columns) ?? "*");
      appendFilters(params, options?.filters);
      if (options?.or) appendOr(params, options.or);
      const order = options?.order ? ([] as BbffOrder[]).concat(options.order) : [];
      if (order.length > 0) {
        params.set("order", order.map((o) => `${o.column}.${o.ascending === false ? "desc" : "asc"}`).join(","));
      }
      params.set("limit", "1");
      const listRows = await rows<T>(tablePath(table, params), { method: "GET", signal: options?.signal });
      if (listRows.length === 0) {
        throw new BbffDataError("not_found", 404, "No row found.");
      }
      return listRows[0];
    },

    async insert<T>(table: string, values: Row | Row[], options?: BbffWriteOptions) {
      return rows<T>(tablePath(table, returning(options)), {
        method: "POST",
        body: JSON.stringify(values),
        prefer: "return=representation",
        signal: options?.signal,
      });
    },

    async update<T>(table: string, values: Row, options: BbffFilteredWriteOptions) {
      const params = returning(options);
      requireFilters(params, options, "update");
      return rows<T>(tablePath(table, params), {
        method: "PATCH",
        body: JSON.stringify(values),
        prefer: "return=representation",
        signal: options.signal,
      });
    },

    async delete<T>(table: string, options: BbffFilteredWriteOptions) {
      const params = returning(options);
      requireFilters(params, options, "delete");
      return rows<T>(tablePath(table, params), {
        method: "DELETE",
        prefer: "return=representation",
        signal: options.signal,
      });
    },

    async upsert<T>(table: string, values: Row | Row[], options?: BbffUpsertOptions) {
      const params = returning(options);
      const onConflict = list(options?.onConflict);
      if (onConflict) params.set("on_conflict", onConflict);
      return rows<T>(tablePath(table, params), {
        method: "POST",
        body: JSON.stringify(values),
        prefer: `${options?.ignoreDuplicates ? "resolution=ignore-duplicates" : "resolution=merge-duplicates"},return=representation`,
        signal: options?.signal,
      });
    },

    async rpc<T>(name: string, args?: Row, options?: { signal?: AbortSignal }) {
      const response = await send(`/rest/v1/rpc/${checkName(name, "function")}`, {
        method: "POST",
        body: JSON.stringify(args ?? {}),
        signal: options?.signal,
      });
      return (await readJson(response)) as T;
    },

    async callFunction(name: string, body?: unknown, options?: BbffFunctionOptions) {
      const method = options?.method ?? "POST";
      const response = await send(`/functions/v1/${checkName(name, "function")}`, {
        method,
        ...(body !== undefined && method !== "GET" ? { body: JSON.stringify(body) } : {}),
        signal: options?.signal,
      });
      return options?.responseType === "response" ? response : readJson(response);
    },

    async download(path: string, options?: { signal?: AbortSignal }) {
      if (typeof path !== "string" || !path.startsWith(STORAGE_DOWNLOAD_PREFIX)) {
        throw new BbffDataError("bad_request", undefined, "Invalid storage path.");
      }
      return send(path, { method: "GET", signal: options?.signal });
    },
  } as BbffDataClient;
}

let sharedBbffDataClient: BbffDataClient | null = null;

/** The app-wide data client, bound to the same shared token provider the chat uses. */
export function getBbffDataClient(): BbffDataClient {
  if (!sharedBbffDataClient) sharedBbffDataClient = createBbffDataClient();
  return sharedBbffDataClient;
}
