import { readDesktopDistributionInfo } from "./desktop";

export type SupabaseConfig = {
  supabaseUrl: string;
  supabaseAnonKey: string;
};

export type SupabaseConfigSources = {
  env?: Record<string, string | undefined>;
  distribution?: {
    supabaseUrl?: string;
    supabaseAnonKey?: string;
  };
};

/**
 * Reads Supabase configuration from build-time Vite environment variables,
 * falling back to desktop distribution metadata, falling back to empty strings.
 * Trims values and strips any trailing slashes from the URL.
 *
 * For tests, an optional `sources` object can be provided to override env/distribution.
 */
export function readSupabaseConfig(sources?: SupabaseConfigSources): SupabaseConfig {
  const env = sources?.env ?? (typeof import.meta !== "undefined" ? import.meta.env : undefined);
  const dist = sources?.distribution ?? readDesktopDistributionInfo();

  const envUrl = typeof env?.VITE_SUPABASE_URL === "string" ? env.VITE_SUPABASE_URL.trim() : "";
  const distUrl = typeof dist?.supabaseUrl === "string" ? dist.supabaseUrl.trim() : "";
  let supabaseUrl = envUrl || distUrl || "";

  const envKey = typeof env?.VITE_SUPABASE_ANON_KEY === "string" ? env.VITE_SUPABASE_ANON_KEY.trim() : "";
  const distKey = typeof dist?.supabaseAnonKey === "string" ? dist.supabaseAnonKey.trim() : "";
  const supabaseAnonKey = envKey || distKey || "";

  if (supabaseUrl.endsWith("/")) {
    supabaseUrl = supabaseUrl.replace(/\/+$/, "");
  }

  return {
    supabaseUrl,
    supabaseAnonKey,
  };
}

/**
 * Checks whether Supabase is configured with valid credentials:
 * both fields are non-empty and the URL starts with `https://` or is a loopback `http://` URL.
 */
export function isSupabaseConfigured(
  config?: { supabaseUrl?: string; supabaseAnonKey?: string } | null,
): boolean {
  if (!config) return false;
  const url = typeof config.supabaseUrl === "string" ? config.supabaseUrl.trim() : "";
  const key = typeof config.supabaseAnonKey === "string" ? config.supabaseAnonKey.trim() : "";

  if (!url || !key) return false;

  if (url.startsWith("https://")) {
    return true;
  }

  if (url.startsWith("http://")) {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase();
      return (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "[::1]" ||
        host === "::1"
      );
    } catch {
      return false;
    }
  }

  return false;
}
