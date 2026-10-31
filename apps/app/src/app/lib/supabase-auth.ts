import { isSupabaseConfigured, readSupabaseConfig } from "./supabase-config";

export type SupabaseSession = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user?: {
    id: string;
    email: string;
  };
};

export type SupabaseAuthErrorKind =
  | "not_configured"
  | "invalid_credentials"
  | "session_expired"
  | "rate_limited"
  | "network"
  | "server";

export class SupabaseAuthError extends Error {
  kind: SupabaseAuthErrorKind;
  status?: number;

  constructor(kind: SupabaseAuthErrorKind, status?: number) {
    super(`Supabase auth error: ${kind}`);
    this.name = "SupabaseAuthError";
    this.kind = kind;
    this.status = status;
  }
}

type Common = {
  config?: { supabaseUrl: string; supabaseAnonKey: string };
  fetchImpl?: typeof fetch;
  now?: () => number;
};

export function sessionNeedsRefresh(
  session: Pick<SupabaseSession, "expiresAt">,
  nowSeconds: number,
  skewSeconds = 120,
): boolean {
  return nowSeconds + skewSeconds >= session.expiresAt;
}

function parseSessionPayload(body: unknown, now: () => number, status?: number): SupabaseSession {
  if (!body || typeof body !== "object") {
    throw new SupabaseAuthError("server", status);
  }

  const data = body as Record<string, unknown>;
  const accessToken = typeof data.access_token === "string" ? data.access_token : "";
  const refreshToken = typeof data.refresh_token === "string" ? data.refresh_token : "";

  if (!accessToken || !refreshToken) {
    throw new SupabaseAuthError("server", status);
  }

  let expiresAt: number;
  if (typeof data.expires_at === "number" && Number.isFinite(data.expires_at)) {
    expiresAt = data.expires_at;
  } else if (typeof data.expires_in === "number" && Number.isFinite(data.expires_in)) {
    expiresAt = Math.floor(now() / 1000) + data.expires_in;
  } else {
    throw new SupabaseAuthError("server", status);
  }

  let user: { id: string; email: string } | undefined;
  if (
    data.user &&
    typeof data.user === "object" &&
    typeof (data.user as Record<string, unknown>).id === "string" &&
    typeof (data.user as Record<string, unknown>).email === "string"
  ) {
    const u = data.user as Record<string, unknown>;
    user = {
      id: u.id as string,
      email: u.email as string,
    };
  }

  return {
    accessToken,
    refreshToken,
    expiresAt,
    ...(user ? { user } : {}),
  };
}

export async function signInWithPassword(
  args: Common & { email: string; password: string },
): Promise<SupabaseSession> {
  const config = args.config ?? readSupabaseConfig();
  const supabaseUrl = config?.supabaseUrl?.trim().replace(/\/+$/, "") ?? "";
  const supabaseAnonKey = config?.supabaseAnonKey?.trim() ?? "";

  if (!isSupabaseConfigured({ supabaseUrl, supabaseAnonKey })) {
    throw new SupabaseAuthError("not_configured");
  }

  const fetchFn = args.fetchImpl ?? fetch;
  const now = args.now ?? (() => Date.now());

  let response: Response;
  try {
    response = await fetchFn(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: {
        "apikey": supabaseAnonKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: args.email,
        password: args.password,
      }),
    });
  } catch {
    throw new SupabaseAuthError("network");
  }

  if (!response.ok) {
    const status = response.status;
    if (status === 400 || status === 401 || status === 422) {
      throw new SupabaseAuthError("invalid_credentials", status);
    }
    if (status === 429) {
      throw new SupabaseAuthError("rate_limited", status);
    }
    throw new SupabaseAuthError("server", status);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SupabaseAuthError("server", response.status);
  }

  return parseSessionPayload(body, now, response.status);
}

export async function refreshSession(
  args: Common & { refreshToken: string },
): Promise<SupabaseSession> {
  const config = args.config ?? readSupabaseConfig();
  const supabaseUrl = config?.supabaseUrl?.trim().replace(/\/+$/, "") ?? "";
  const supabaseAnonKey = config?.supabaseAnonKey?.trim() ?? "";

  if (!isSupabaseConfigured({ supabaseUrl, supabaseAnonKey })) {
    throw new SupabaseAuthError("not_configured");
  }

  const fetchFn = args.fetchImpl ?? fetch;
  const now = args.now ?? (() => Date.now());

  let response: Response;
  try {
    response = await fetchFn(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: {
        "apikey": supabaseAnonKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refresh_token: args.refreshToken,
      }),
    });
  } catch {
    throw new SupabaseAuthError("network");
  }

  if (!response.ok) {
    const status = response.status;
    if (status === 400 || status === 401 || status === 403 || status === 422) {
      throw new SupabaseAuthError("session_expired", status);
    }
    if (status === 429) {
      throw new SupabaseAuthError("rate_limited", status);
    }
    throw new SupabaseAuthError("server", status);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new SupabaseAuthError("server", response.status);
  }

  return parseSessionPayload(body, now, response.status);
}
