import { isSupabaseConfigured, readSupabaseConfig } from "./supabase-config";

/**
 * Returns true when the application is running as a BBFF-managed build,
 * determined by valid Supabase service configuration (via Vite environment
 * variables or desktop distribution metadata).
 */
export function isBbffManagedBuild(): boolean {
  return isSupabaseConfigured(readSupabaseConfig());
}
