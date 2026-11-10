import path from "node:path";

/**
 * @typedef {{
 *   isPackaged?: boolean;
 *   resourcesPath?: string | null;
 *   electronDir?: string | null;
 *   join?: (...paths: string[]) => string;
 * }} BbffConfigPathsOptions
 */

/**
 * Returns the candidate paths to search for bbff-config files in priority order.
 * If packaged with a valid resourcesPath:
 *   1. <resourcesPath>/bbff-config.local.json
 *   2. <resourcesPath>/bbff-config.json
 * Followed by development paths:
 *   3. <electronDir>/../bbff-config.local.json
 *   4. <electronDir>/../bbff-config.json
 *
 * Never throws and never returns empty strings.
 * @param {BbffConfigPathsOptions} [options]
 * @returns {string[]}
 */
export function bbffConfigPaths(options = {}) {
  if (!options || typeof options !== "object") return [];
  const { isPackaged, resourcesPath, electronDir, join = path.join } = options;
  const joiner = typeof join === "function" ? join : path.join;

  const safeJoin = (...args) => {
    try {
      const result = joiner(...args);
      return typeof result === "string" ? result : "";
    } catch {
      return "";
    }
  };

  const paths = [];
  if (Boolean(isPackaged) && typeof resourcesPath === "string" && resourcesPath.trim().length > 0) {
    const p1 = safeJoin(resourcesPath, "bbff-config.local.json");
    if (p1) paths.push(p1);
    const p2 = safeJoin(resourcesPath, "bbff-config.json");
    if (p2) paths.push(p2);
  }

  if (typeof electronDir === "string" && electronDir.trim().length > 0) {
    const p3 = safeJoin(electronDir, "..", "bbff-config.local.json");
    if (p3) paths.push(p3);
    const p4 = safeJoin(electronDir, "..", "bbff-config.json");
    if (p4) paths.push(p4);
  }

  return paths.filter((p) => typeof p === "string" && p.length > 0);
}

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
 * @returns {Promise<{ supabaseUrl: string; supabaseAnonKey: string; egressMode?: string }>}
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
        // Raw value; egress-policy.mjs decides what it means.
        ...(typeof parsed.egressMode === "string" ? { egressMode: parsed.egressMode } : {}),
      };
    } catch {
      return empty;
    }
  }

  return empty;
}
