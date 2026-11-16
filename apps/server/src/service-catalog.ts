/**
 * Turns "connect my X" into at most three connection candidates: services BBFF
 * reviewed first, then the public MCP registry (never reviewed), then a pasted
 * MCP URL or a website sign-in. Resolving only reads; connecting is a separate,
 * click-only route.
 */
import {
  reviewedServicesSchema,
  serviceConnectionCandidateSchema,
  type ReviewedService,
  type ServiceConnectionCandidate,
} from "@harness/types/service-connection";
import { z } from "zod";

import { ApiError } from "./errors.js";
import { isLocalManagedMcpPrivateAddress } from "./local-managed-mcp-url-guard.js";
import { externalFetch } from "./server-fetch.js";
import reviewedServicesJson from "./service-catalog/reviewed-services.json" with { type: "json" };

export const REGISTRY_SERVERS_URL = "https://registry.modelcontextprotocol.io/v0.1/servers";
export const MAX_CANDIDATES = 3;
const REGISTRY_PAGE_SIZE = 20;
const REGISTRY_DEADLINE_MS = 5_000;
const REGISTRY_META_KEY = "io.modelcontextprotocol.registry/official";
const NOT_REVIEWED_CAPABILITIES = "Tools provided by this MCP server. BBFF has not reviewed it.";

export const reviewedServices: readonly ReviewedService[] = reviewedServicesSchema.parse(reviewedServicesJson);

export type ResolveInput = { service?: string; url?: string; website?: string };
export type RegistryFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type ResolveDependencies = {
  reviewed?: readonly ReviewedService[];
  fetchImpl?: RegistryFetch;
  registryDeadlineMs?: number;
};

const registryEntrySchema = z.object({
  server: z.object({
    name: z.string(),
    title: z.string().optional(),
    description: z.string().optional(),
    websiteUrl: z.string().optional(),
    remotes: z.array(z.object({
      type: z.string(),
      url: z.string(),
      headers: z.array(z.object({
        name: z.string(),
        description: z.string().optional(),
        isRequired: z.boolean().optional(),
        isSecret: z.boolean().optional(),
      })).optional(),
    })).optional(),
  }),
  _meta: z.record(z.string(), z.unknown()).optional(),
});
const registryResponseSchema = z.object({ servers: z.array(z.unknown()) });

function slug(text: string): string {
  const cleaned = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const named = /^[a-z]/.test(cleaned) ? cleaned : `svc-${cleaned}`;
  return named.slice(0, 41).replace(/-+$/, "");
}

function isPublicHttpsUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (/^[\d.]+$/.test(host) || host.includes(":")) return isLocalManagedMcpPrivateAddress(host) ? null : url;
  return host.includes(".") ? url : null;
}

function reviewedCandidate(service: ReviewedService): ServiceConnectionCandidate {
  const base = {
    source: "reviewed" as const,
    catalogId: service.id,
    name: service.name,
    connectionName: service.id,
    ...(service.icon ? { icon: service.icon } : {}),
    reviewed: true,
    capabilities: service.capabilities,
    hosts: service.hosts,
  };
  switch (service.kind) {
    case "remote-oauth":
    case "remote-none":
      return { ...base, kind: service.kind, url: service.url };
    case "remote-key":
      return { ...base, kind: service.kind, url: service.url, keyHelpUrl: service.keyHelpUrl, keyLabel: service.keyLabel };
    case "local-program":
      return { ...base, kind: service.kind, program: { runtime: service.runtime, args: service.args } };
    case "browser-fallback":
      return { ...base, kind: service.kind, siteUrl: service.siteUrl };
  }
}

function matchScore(service: ReviewedService, query: string): number {
  const terms = [service.id, service.name, ...service.aliases].map((term) => term.toLowerCase());
  const words = ` ${query.replace(/[^a-z0-9]+/g, " ").trim()} `;
  let best = 0;
  for (const term of terms) {
    const bare = term.replace(/[^a-z0-9]+/g, " ").trim();
    if (query === term || query === bare) best = Math.max(best, 3);
    else if (words.includes(` ${bare} `)) best = Math.max(best, 2);
    else if (query.length >= 3 && bare.includes(query)) best = Math.max(best, 1);
  }
  return best;
}

function reviewedMatches(reviewed: readonly ReviewedService[], service: string): ServiceConnectionCandidate[] {
  const query = service.toLowerCase().trim();
  return reviewed
    .map((entry, index) => ({ entry, index, score: matchScore(entry, query) }))
    .filter((match) => match.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((match) => reviewedCandidate(match.entry));
}

function pastedCandidate(raw: string): ServiceConnectionCandidate {
  const url = isPublicHttpsUrl(raw.trim());
  if (!url) throw new ApiError(400, "invalid_url", "Paste a public https:// MCP server link.");
  return serviceConnectionCandidateSchema.parse({
    source: "pasted",
    name: url.hostname,
    connectionName: slug(url.hostname),
    kind: "remote-oauth",
    reviewed: false,
    capabilities: NOT_REVIEWED_CAPABILITIES,
    hosts: [url.hostname.toLowerCase()],
    url: url.toString(),
  });
}

function websiteCandidate(raw: string): ServiceConnectionCandidate {
  const url = isPublicHttpsUrl(raw.trim());
  if (!url) throw new ApiError(400, "invalid_url", "Give the website as a public https:// address.");
  return serviceConnectionCandidateSchema.parse({
    source: "website",
    name: url.hostname,
    connectionName: slug(url.hostname),
    kind: "browser-fallback",
    reviewed: false,
    capabilities: "Sign in to this site in the built-in browser; the assistant then uses the site for you. BBFF has not reviewed it.",
    hosts: [url.hostname.toLowerCase()],
    siteUrl: url.origin,
  });
}

function registryCandidate(raw: unknown): ServiceConnectionCandidate | null {
  const entry = registryEntrySchema.safeParse(raw);
  if (!entry.success) return null;
  const { server, _meta } = entry.data;
  const official = _meta?.[REGISTRY_META_KEY];
  if (typeof official !== "object" || official === null || !("status" in official) || official.status !== "active") return null;
  const remote = server.remotes?.find((candidate) => candidate.type === "streamable-http");
  if (!remote || remote.url.includes("{")) return null;
  const url = isPublicHttpsUrl(remote.url);
  if (!url) return null;
  const required = (remote.headers ?? []).filter((header) => header.isRequired);
  const keyHeader = required.length === 1 && required[0]?.isSecret && required[0].name.toLowerCase() === "authorization" ? required[0] : null;
  if (required.length > 0 && !keyHeader) return null;
  const website = server.websiteUrl && isPublicHttpsUrl(server.websiteUrl) ? server.websiteUrl : undefined;
  const publisher = server.name.includes("/") ? server.name.slice(0, server.name.indexOf("/")) : undefined;
  const candidate = serviceConnectionCandidateSchema.safeParse({
    source: "registry",
    name: (server.title ?? server.name.slice(server.name.lastIndexOf("/") + 1)).slice(0, 120),
    connectionName: slug(server.name.slice(server.name.lastIndexOf("/") + 1) || url.hostname),
    kind: keyHeader ? "remote-key" : "remote-oauth",
    reviewed: false,
    capabilities: (server.description ?? NOT_REVIEWED_CAPABILITIES).slice(0, 400),
    hosts: [url.hostname.toLowerCase()],
    url: url.toString(),
    ...(keyHeader ? { keyLabel: (keyHeader.description ?? "API key").slice(0, 60), ...(website ? { keyHelpUrl: website } : {}) } : {}),
    ...(publisher ? { publisher: publisher.slice(0, 120) } : {}),
  });
  return candidate.success ? candidate.data : null;
}

async function registryCandidates(service: string, deps: ResolveDependencies): Promise<ServiceConnectionCandidate[]> {
  const url = new URL(REGISTRY_SERVERS_URL);
  url.searchParams.set("search", service);
  url.searchParams.set("limit", String(REGISTRY_PAGE_SIZE));
  url.searchParams.set("version", "latest");
  try {
    const response = await (deps.fetchImpl ?? externalFetch)(url.toString(), {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(deps.registryDeadlineMs ?? REGISTRY_DEADLINE_MS),
    });
    if (!response.ok) return [];
    const body = registryResponseSchema.parse(await response.json());
    return body.servers.flatMap((raw) => registryCandidate(raw) ?? []);
  } catch {
    return [];
  }
}

function dedupeByHost(candidates: ServiceConnectionCandidate[]): ServiceConnectionCandidate[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const host = candidate.hosts[0]!;
    if (seen.has(host)) return false;
    seen.add(host);
    return true;
  });
}

/** Candidates in the order the card should offer them, best match first, at most three. */
export async function resolveServiceCandidates(input: ResolveInput, deps: ResolveDependencies = {}): Promise<ServiceConnectionCandidate[]> {
  if (input.url?.trim()) return [pastedCandidate(input.url)];
  const website = input.website?.trim() ? websiteCandidate(input.website) : null;
  const service = input.service?.trim() ?? "";
  const room = MAX_CANDIDATES - (website ? 1 : 0);
  const matches = service ? reviewedMatches(deps.reviewed ?? reviewedServices, service) : [];
  const fromRegistry = service && matches.length < room ? await registryCandidates(service, deps) : [];
  const listed = dedupeByHost([...matches, ...fromRegistry]).slice(0, room);
  return website ? [...listed, website] : listed;
}
