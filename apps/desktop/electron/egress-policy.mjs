/**
 * The desktop's outbound allow-list. Pure (no electron import) so the main
 * process, the window CSP and the tests share one definition.
 *
 * Two modes:
 *  - "product": only the allow-listed hosts (below) plus loopback.
 *  - "internal": today's behaviour, every host (requests are still logged).
 *
 * Owner-decision switches live here, one line each:
 *  - DEFAULT_EGRESS_MODE: what a build without an `egressMode` setting does.
 *  - PRODUCT_LITERAL_HOSTS: fixed hosts besides the Supabase project host.
 *  - PRODUCT_UPDATER_ENABLED: whether the app updater runs in product mode.
 */

export const DEFAULT_EGRESS_MODE = "product";
/**
 * Voice agent socket opened by the renderer with a short-lived signed URL, and
 * the public MCP registry the server searches when the person asks to connect a service.
 */
export const PRODUCT_LITERAL_HOSTS = Object.freeze(["api.elevenlabs.io", "registry.modelcontextprotocol.io"]);
export const PRODUCT_UPDATER_ENABLED = false;

/** @param {string} hostname */
export function isLoopbackHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost"
    || host.endsWith(".localhost")
    || host === "::1"
    || /^127(?:\.\d{1,3}){3}$/.test(host);
}

const REMOTE_SCHEMES = new Set(["https:", "wss:"]);
const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

/**
 * Exactly "internal" selects internal mode; anything else is the default.
 * The environment override works only for an unpackaged app.
 * @param {{ configMode?: unknown, envMode?: unknown, isPackaged?: boolean }} input
 * @returns {"product" | "internal"}
 */
export function resolveEgressMode({ configMode, envMode, isPackaged = true } = {}) {
  const chosen = !isPackaged && (envMode === "internal" || envMode === "product") ? envMode : configMode;
  return chosen === "internal" || chosen === "product" ? chosen : DEFAULT_EGRESS_MODE;
}

/**
 * @param {{ mode?: string, supabaseUrl?: string }} input
 * @returns {{ mode: "product" | "internal", hosts: string[], updatesEnabled: boolean }}
 */
export function buildEgressPolicy({ mode, supabaseUrl } = {}) {
  let host = "";
  try {
    host = supabaseUrl ? new URL(supabaseUrl).hostname.toLowerCase() : "";
  } catch {
    host = "";
  }
  // A build without a Supabase project has nothing to allow.
  if (mode !== "product" || !host) return { mode: "internal", hosts: [], updatesEnabled: true };
  return { mode: "product", hosts: [host, ...PRODUCT_LITERAL_HOSTS], updatesEnabled: PRODUCT_UPDATER_ENABLED };
}

/** @param {unknown} input string, URL or Request-like */
function parse(input) {
  try {
    return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : String(/** @type {any} */ (input)?.url ?? ""));
  } catch {
    return null;
  }
}

/**
 * @param {{ mode: string, hosts: string[] }} policy
 * @param {unknown} input
 */
export function egressAllowed(policy, input) {
  if (policy.mode !== "product") return true;
  const url = parse(input);
  if (!url) return false;
  if (!NETWORK_SCHEMES.has(url.protocol)) return true;
  if (isLoopbackHostname(url.hostname)) return true;
  return REMOTE_SCHEMES.has(url.protocol) && policy.hosts.includes(url.hostname.toLowerCase());
}

/**
 * Wraps Electron's `net` so a blocked request fails before it leaves. Only
 * `fetch` is exposed; any new use of the raw `net` bypasses this guard.
 * @param {{ fetch: (input: any, init?: any) => Promise<any> }} net
 * @param {{ mode: string, hosts: string[] }} policy
 * @param {{ blocked: (host: string, resourceType: string, via: string) => void }} recorder
 */
export function guardElectronNet(net, policy, recorder) {
  return {
    fetch: (input, init) => {
      if (egressAllowed(policy, input)) return net.fetch(input, init);
      const host = parse(input)?.host ?? "unknown";
      recorder.blocked(host, "fetch", "main-fetch");
      return Promise.reject(Object.assign(new Error(`This build does not connect to ${host}.`), { code: "egress_blocked" }));
    },
  };
}

// Two-label public suffixes the site name must keep a third label for. A short
// list on purpose: it only decides how many pages one approval covers.
const TWO_LABEL_SUFFIXES = /^(?:co|com|org|net|gov|ac|edu)\.[a-z]{2}$/;

/** The site a host belongs to: its registrable domain (an IP address stays whole). */
function siteKey(host) {
  if (/^[\d.]+$/.test(host) || host.includes(":")) return host;
  const labels = host.split(".");
  const take = labels.length >= 3 && TWO_LABEL_SUFFIXES.test(labels.slice(-2).join(".")) ? 3 : 2;
  return labels.slice(-take).join(".");
}

/**
 * Should the person be asked before the agent opens this page in the browser?
 * Only in product mode, only for a web page on another machine that is not one
 * of the app's own hosts. The person's own navigation never comes here.
 * @param {{ mode: string, hosts: string[] } | undefined} policy
 * @param {unknown} input
 * @returns {{ ask: boolean, site: string, host: string }}
 */
export function browserEgressDecision(policy, input) {
  const url = parse(input);
  const none = { ask: false, site: "", host: "" };
  if (policy?.mode !== "product" || !url || !NETWORK_SCHEMES.has(url.protocol)) return none;
  const host = url.hostname.toLowerCase();
  if (isLoopbackHostname(host) || policy.hosts.includes(host)) return none;
  return { ask: true, site: siteKey(host), host };
}
