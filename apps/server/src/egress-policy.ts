/**
 * The server's view of the outbound allow-list. The desktop decides the mode
 * and the host list (apps/desktop/electron/egress-policy.mjs) and hands them
 * over as HARNESS_EGRESS_MODE / HARNESS_EGRESS_ALLOW, so there is one list.
 * A server started without them (standalone, dev) is internal: nothing blocked.
 */
import { recordGlobalAudit } from "./audit.js";

export type EgressVia = "server-fetch" | "managed-mcp" | "diagnostic" | "loopback-fetch" | "engine-proxy";
export type ServerEgressPolicy = { mode: "product" | "internal"; hosts: string[] };

export class EgressBlockedError extends Error {
  readonly code = "egress_blocked";
  readonly host: string;

  constructor(host: string) {
    super(`This build does not connect to ${host}.`);
    this.name = "EgressBlockedError";
    this.host = host;
  }
}

export function egressPolicyFromEnv(env: NodeJS.ProcessEnv = process.env): ServerEgressPolicy {
  if (env.HARNESS_EGRESS_MODE !== "product") return { mode: "internal", hosts: [] };
  const hosts = (env.HARNESS_EGRESS_ALLOW ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  return { mode: "product", hosts };
}

type UrlInput = string | URL | Request;

function parseUrl(input: UrlInput): URL | null {
  try {
    return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  } catch {
    return null;
  }
}

// Same spellings as the desktop's isLoopbackHostname.
function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

const serviceHostsById = new Map<string, Set<string>>();

/** Hosts of a connected service: allowed from the moment it connects until it is revoked. */
export function allowServiceHosts(id: string, hosts: readonly string[]): void {
  serviceHostsById.set(id, new Set(hosts.map((host) => host.trim().toLowerCase()).filter(Boolean)));
}

export function revokeServiceHosts(id: string): void {
  serviceHostsById.delete(id);
}

export function allowedServiceHosts(id: string): string[] {
  return [...(serviceHostsById.get(id) ?? [])].sort();
}

export function resetServiceHostsForTesting(): void {
  serviceHostsById.clear();
}

function isServiceHost(host: string): boolean {
  for (const hosts of serviceHostsById.values()) if (hosts.has(host)) return true;
  return false;
}

export type EgressCheckOptions = {
  loopbackOnly?: boolean;
  /** Extra hosts the caller may reach, such as every hop of one sign-in attempt. */
  alsoAllow?: (host: string) => boolean;
};

export function isEgressAllowed(policy: ServerEgressPolicy, input: UrlInput, options: EgressCheckOptions = {}): boolean {
  if (policy.mode !== "product") return true;
  const url = parseUrl(input);
  if (!url) return false;
  if (!NETWORK_SCHEMES.has(url.protocol)) return true;
  if (isLoopbackHostname(url.hostname)) return true;
  if (options.loopbackOnly) return false;
  if (url.protocol !== "https:" && url.protocol !== "wss:") return false;
  const host = url.hostname.toLowerCase();
  return policy.hosts.includes(host) || isServiceHost(host) || (options.alsoAllow?.(host) ?? false);
}

const recorded = new Set<string>();

export function resetEgressAuditForTesting(): void {
  recorded.clear();
}

function recordOnce(kind: "network.egress" | "network.blocked", host: string, via: EgressVia): void {
  const key = `${kind}:${host}:${via}`;
  if (recorded.has(key)) return;
  recorded.add(key);
  // Host and port only: a path or query can carry a token.
  recordGlobalAudit({ kind, actor: "harness", detail: { host, via } });
}

/**
 * Throws EgressBlockedError when the policy does not allow the request, and
 * records each host once per process. `loopbackOnly` is for calls that must
 * only ever reach this machine (the engine).
 */
export function assertEgressAllowed(input: UrlInput, via: EgressVia, options: EgressCheckOptions & { policy?: ServerEgressPolicy } = {}): void {
  const policy = options.policy ?? egressPolicyFromEnv();
  const url = parseUrl(input);
  const host = url?.host.toLowerCase() ?? "unknown";
  if (!isEgressAllowed(policy, input, options)) {
    recordOnce("network.blocked", host, via);
    throw new EgressBlockedError(host);
  }
  // Allowed remote hosts are logged in product mode only; internal builds keep today's quiet server.
  if (policy.mode === "product" && url && NETWORK_SCHEMES.has(url.protocol) && !isLoopbackHostname(url.hostname)) recordOnce("network.egress", host, via);
}

const PROXY_NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "NO_PROXY", "no_proxy"] as const;

/**
 * What the engine's environment gets in product mode: every remote request goes
 * through the local egress proxy, loopback stays direct, and the web-search
 * providers are off. The person's own proxy variables move to
 * HARNESS_SHELL_PROXY_ENV so agent shells keep them (shells are not proxied).
 */
export function productEngineEnv(proxyUrl: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const original: Record<string, string> = {};
  for (const name of PROXY_NAMES) {
    const value = env[name];
    if (value) original[name] = value;
  }
  const loopback = "127.0.0.1,localhost,::1";
  return {
    HTTPS_PROXY: proxyUrl,
    HTTP_PROXY: proxyUrl,
    https_proxy: proxyUrl,
    http_proxy: proxyUrl,
    NO_PROXY: loopback,
    no_proxy: loopback,
    OPENCODE_EXPERIMENTAL: "false",
    OPENCODE_ENABLE_EXA: "false",
    OPENCODE_EXPERIMENTAL_EXA: "false",
    OPENCODE_ENABLE_PARALLEL: "false",
    OPENCODE_EXPERIMENTAL_PARALLEL: "false",
    OPENCODE_WEBSEARCH_PROVIDER: "",
    EXA_API_KEY: "",
    PARALLEL_API_KEY: "",
    HARNESS_SHELL_PROXY_ENV: JSON.stringify(original),
  };
}

/**
 * The decisions for the engine's local egress proxy: only https (port 443) to
 * an allowed host, and each decision audited once.
 */
export function engineProxyHooks(policy: ServerEgressPolicy): {
  isAllowed: (host: string, port: number) => boolean;
  onDecision: (decision: { host: string; port: number; allowed: boolean }) => void;
} {
  return {
    isAllowed: (host, port) => port === 443 && isEgressAllowed(policy, `https://${host}`),
    onDecision: ({ host, port, allowed }) => recordOnce(allowed ? "network.egress" : "network.blocked", port === 443 ? host : `${host}:${port}`, "engine-proxy"),
  };
}
