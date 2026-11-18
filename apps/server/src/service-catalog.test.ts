import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  reviewedServicesSchema,
  serviceConnectionCandidateSchema,
  serviceConnectionResolveResultSchema,
  type ReviewedService,
} from "@harness/types/service-connection";

import { ApiError } from "./errors.js";
import reviewedServicesJson from "./service-catalog/reviewed-services.json" with { type: "json" };
import { startServer } from "./server.js";
import { MAX_CANDIDATES, REGISTRY_SERVERS_URL, resolveServiceCandidates, reviewedServices, type RegistryFetch } from "./service-catalog.js";
import type { ServerConfig } from "./types.js";

const OFFICIAL = "io.modelcontextprotocol.registry/official";
const entry = (name: string, patch: Record<string, unknown> = {}, status = "active") => ({
  server: { name, description: `${name} tools`, version: "1.0.0", remotes: [{ type: "streamable-http", url: `https://${name.split("/")[1]}.example.test/mcp` }], ...patch },
  _meta: { [OFFICIAL]: { status, isLatest: true } },
});
const registry = (servers: unknown[], calls: string[] = []): RegistryFetch => async (url) => {
  calls.push(url);
  return Response.json({ servers, metadata: { count: servers.length } });
};
const failing = (reply: () => Response | Promise<Response>): RegistryFetch => async () => reply();
const base = { ...reviewedServicesJson[0]! } as unknown as ReviewedService;

describe("reviewed service catalog", () => {
  test("the reviewed JSON parses, and each url and site host is listed in hosts", () => {
    expect(reviewedServicesSchema.safeParse(reviewedServicesJson).success).toBe(true);
    expect(reviewedServices.length).toBeGreaterThan(0);
    for (const service of reviewedServices) {
      const entryUrl = "url" in service ? service.url : "siteUrl" in service ? service.siteUrl : null;
      if (entryUrl) expect(service.hosts).toContain(new URL(entryUrl).hostname);
    }
    expect(reviewedServicesSchema.safeParse([{ ...base, hosts: ["elsewhere.example.test"] }]).success).toBe(false);
  });

  test("ids are unique, urls are https, and a local program is pinned and cannot carry secrets", () => {
    expect(new Set(reviewedServices.map((service) => service.id)).size).toBe(reviewedServices.length);
    expect(reviewedServicesSchema.safeParse([base, base]).success).toBe(false);
    expect(reviewedServicesSchema.safeParse([{ ...base, url: "http://mcp.notion.com/mcp" }]).success).toBe(false);
    const program = {
      id: "local-thing", name: "Local thing", aliases: [], capabilities: "Does a thing.", docsUrl: "https://example.test/docs",
      hosts: ["api.example.test"], kind: "local-program", runtime: "npx", args: ["-y", "@example/mcp@1.2.3"],
    };
    expect(reviewedServicesSchema.safeParse([program]).success).toBe(true);
    expect(reviewedServicesSchema.safeParse([{ ...program, env: { API_KEY: "x" } }]).success).toBe(false);
    expect(reviewedServicesSchema.safeParse([{ ...program, args: ["-y", "@example/mcp"] }]).success).toBe(false);
  });
});

describe("resolveServiceCandidates", () => {
  test("a reviewed match comes first and at most three candidates are returned", async () => {
    const crowd = ["a", "b", "c", "d"].map((letter) => entry(`io.example/gmail-${letter}`));
    const candidates = await resolveServiceCandidates({ service: "my gmail", website: "https://example.test" }, { fetchImpl: registry(crowd) });
    expect(candidates.length).toBeLessThanOrEqual(MAX_CANDIDATES);
    expect(candidates[0]).toMatchObject({ source: "reviewed", catalogId: "gmail", kind: "browser-fallback", reviewed: true });
    for (const candidate of candidates) expect(serviceConnectionCandidateSchema.safeParse(candidate).success).toBe(true);
    expect((await resolveServiceCandidates({ service: "Notion" }, { fetchImpl: registry([]) }))[0]).toMatchObject({ catalogId: "notion", kind: "remote-oauth" });
  });

  test("a reviewed match is the only thing listed and the registry is never asked", async () => {
    const calls: string[] = [];
    const crowd = ["a", "b"].map((letter) => entry(`io.example/gmail-${letter}`));
    const candidates = await resolveServiceCandidates({ service: "my gmail" }, { fetchImpl: registry(crowd, calls) });
    expect(calls).toEqual([]);
    expect(candidates.map((candidate) => [candidate.source, candidate.catalogId])).toEqual([["reviewed", "gmail"]]);
  });

  test("registry results are labelled not reviewed, and stdio-only, templated, deleted, plain-http and odd-header entries are dropped", async () => {
    const calls: string[] = [];
    const servers = [
      entry("io.example/open"),
      entry("io.example/keyed", { remotes: [{ type: "streamable-http", url: "https://keyed.example.test/mcp", headers: [{ name: "Authorization", isRequired: true, isSecret: true, description: "Example API key" }] }], websiteUrl: "https://keyed.example.test" }),
      entry("io.example/stdio", { remotes: undefined, packages: [{ registryType: "npm", identifier: "example-mcp", transport: { type: "stdio" } }] }),
      entry("io.example/templated", { remotes: [{ type: "streamable-http", url: "https://{tenant}.example.test/mcp" }] }),
      entry("io.example/deleted", {}, "deleted"),
      entry("io.example/plain", { remotes: [{ type: "streamable-http", url: "http://plain.example.test/mcp" }] }),
      entry("io.example/tenant", { remotes: [{ type: "streamable-http", url: "https://tenant.example.test/mcp", headers: [{ name: "X-Tenant", isRequired: true }] }] }),
      entry("io.example/sse", { remotes: [{ type: "sse", url: "https://sse.example.test/mcp" }] }),
    ];
    const candidates = await resolveServiceCandidates({ service: "zzz-nothing-reviewed" }, { fetchImpl: registry(servers, calls) });
    expect(candidates.map((candidate) => [candidate.connectionName, candidate.kind, candidate.source, candidate.reviewed])).toEqual([
      ["open", "remote-oauth", "registry", false],
      ["keyed", "remote-key", "registry", false],
    ]);
    expect(candidates[1]).toMatchObject({ keyLabel: "Example API key", keyHelpUrl: "https://keyed.example.test" });
    const requested = new URL(calls[0]!);
    expect(`${requested.origin}${requested.pathname}`).toBe(REGISTRY_SERVERS_URL);
    expect(requested.searchParams.get("search")).toBe("zzz-nothing-reviewed");
  });

  test("a registry failure returns the reviewed results only", async () => {
    const reviewedOnly = async (fetchImpl: RegistryFetch) => (await resolveServiceCandidates({ service: "notion" }, { fetchImpl })).map((candidate) => candidate.source);
    expect(await reviewedOnly(failing(() => { throw new Error("offline"); }))).toEqual(["reviewed"]);
    expect(await reviewedOnly(failing(() => new Response("no", { status: 503 })))).toEqual(["reviewed"]);
    expect(await reviewedOnly(failing(() => new Response("<html>", { status: 200 })))).toEqual(["reviewed"]);
  });

  test("a pasted http or loopback URL is refused, and a pasted https URL gives one pasted candidate", async () => {
    const calls: string[] = [];
    const fetchImpl = registry([], calls);
    for (const url of ["http://mcp.example.test/mcp", "https://127.0.0.1/mcp", "https://localhost:8787/mcp", "https://10.0.0.5/mcp", "not a url"]) {
      const refusal = await resolveServiceCandidates({ url }, { fetchImpl }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(ApiError);
      expect((refusal as ApiError).status).toBe(400);
    }
    const candidates = await resolveServiceCandidates({ url: "https://mcp.example.test/mcp", service: "ignored" }, { fetchImpl });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ source: "pasted", reviewed: false, kind: "remote-oauth", url: "https://mcp.example.test/mcp", hosts: ["mcp.example.test"] });
    expect(calls).toEqual([]);
  });
});

describe("GET /service-connections/resolve", () => {
  test("answers candidates for a pasted link and a website over the real route, and needs a client token and a query", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-service-resolve-"));
    const previousDb = process.env.HARNESS_RUNTIME_DB;
    process.env.HARNESS_RUNTIME_DB = join(root, "runtime.sqlite");
    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_service_resolve",
      hostToken: "owh_service_resolve",
      approval: { mode: "auto", timeoutMs: 1_000 },
      corsOrigins: ["*"],
      workspaces: [],
      authorizedRoots: [root],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };
    const server = await startServer(config);
    try {
      const get = (query: string, token: string | null = config.token) =>
        fetch(`http://127.0.0.1:${server.port}/service-connections/resolve?${query}`, token ? { headers: { authorization: `Bearer ${token}` } } : {});
      const pasted = await get("url=https%3A%2F%2Fmcp.example.test%2Fmcp");
      expect(pasted.status).toBe(200);
      expect(serviceConnectionResolveResultSchema.parse(await pasted.json()).candidates).toMatchObject([{ source: "pasted", reviewed: false }]);
      const site = await get("website=https%3A%2F%2Fmail.example.test");
      expect(serviceConnectionResolveResultSchema.parse(await site.json()).candidates).toMatchObject([{ source: "website", kind: "browser-fallback", siteUrl: "https://mail.example.test" }]);
      expect((await get("")).status).toBe(400);
      expect((await get("url=http%3A%2F%2Fmcp.example.test%2Fmcp")).status).toBe(400);
      expect((await get("url=https%3A%2F%2Fmcp.example.test%2Fmcp", null)).status).toBe(401);
    } finally {
      await server.stop();
      if (previousDb === undefined) delete process.env.HARNESS_RUNTIME_DB;
      else process.env.HARNESS_RUNTIME_DB = previousDb;
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
