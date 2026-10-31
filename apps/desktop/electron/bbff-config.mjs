/**
 * @typedef {{
 *   readFile?: (path: string, encoding?: string) => Promise<string | Buffer> | string | Buffer;
 *   paths?: string[] | null;
 * }} LoadBbffConfigOptions
 */

/**
 * Loads hosted service settings from bbff-config.json.
 * Returns { supabaseUrl, supabaseAnonKey } with empty strings when missing or invalid.
 * Accepts only https:// URLs or http:// loopback, trims trailing slashes, and never throws.
 * @param {LoadBbffConfigOptions} [options]
 * @returns {Promise<{ supabaseUrl: string; supabaseAnonKey: string }>}
 */
export async function loadBbffConfig(options = {}) {
  const empty = { supabaseUrl: "", supabaseAnonKey: "" };
  if (!options || typeof options !== "object") return empty;
  const { readFile, paths } = options;
  if (!readFile || !Array.isArray(paths)) return empty;

  for (const filePath of paths) {
    if (!filePath || typeof filePath !== "string") continue;
    let raw;
    try {
      const result = readFile(filePath, "utf8");
      raw = result && typeof /** @type {any} */ (result).then === "function" ? await result : result;
    } catch {
      // Missing file or read error; try next candidate path
      continue;
    }

    try {
      if (typeof raw !== "string" && !Buffer.isBuffer(raw)) return empty;
      const parsed = JSON.parse(String(raw));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return empty;
      }
      if (typeof parsed.supabaseUrl !== "string") {
        return empty;
      }
      const rawUrl = parsed.supabaseUrl.trim();
      if (!rawUrl) return empty;

      const url = new URL(rawUrl);
      if (url.protocol === "https:") {
        // Valid https URL
      } else if (url.protocol === "http:") {
        const hostname = url.hostname.replace(/^\[|\]$/g, "");
        if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "::1") {
          return empty;
        }
      } else {
        return empty;
      }

      const supabaseAnonKey = typeof parsed.supabaseAnonKey === "string" ? parsed.supabaseAnonKey.trim() : "";
      return {
        supabaseUrl: rawUrl.replace(/\/+$/, ""),
        supabaseAnonKey,
      };
    } catch {
      return empty;
    }
  }

  return empty;
}
