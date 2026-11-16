import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAuditTail } from "@harness/audit";
import { resetGlobalAuditForTesting } from "./audit.js";
import { probeCloudEndpointTransport } from "./agent-context-transport-probe.js";
import {
  EgressBlockedError,
  allowServiceHosts,
  allowedServiceHosts,
  assertEgressAllowed,
  egressPolicyFromEnv,
  engineProxyHooks,
  isEgressAllowed,
  productEngineEnv,
  resetEgressAuditForTesting,
  resetServiceHostsForTesting,
  revokeServiceHosts,
} from "./egress-policy.js";
import { createLocalManagedMcpGuardedFetch } from "./local-managed-mcp-url-guard.js";
import { externalFetch, loopbackFetch, runtimeDiagnosticFetch } from "./server-fetch.js";

const ENV_NAMES = ["HARNESS_EGRESS_MODE", "HARNESS_EGRESS_ALLOW", "HARNESS_AUDIT_LOG", "HARNESS_ALLOW_PRIVATE_MCP_URLS", "HARNESS_DEV_MODE"];
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
let tempDir = "";

function product(allow = "project.example.test,api.elevenlabs.io") {
  process.env.HARNESS_EGRESS_MODE = "product";
  process.env.HARNESS_EGRESS_ALLOW = allow;
}

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "harness-egress-policy-"));
});

let testNumber = 0;
beforeEach(() => {
  for (const name of ENV_NAMES) { saved[name] = process.env[name]; delete process.env[name]; }
  process.env.HARNESS_AUDIT_LOG = join(tempDir, `audit-${testNumber += 1}.log`);
  resetGlobalAuditForTesting();
  resetEgressAuditForTesting();
  resetServiceHostsForTesting();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of ENV_NAMES) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
  resetGlobalAuditForTesting();
});

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 100)); // let queued audit writes land
  await rm(tempDir, { recursive: true, force: true });
});

async function networkRecords() {
  for (let i = 0; i < 40; i += 1) {
    const records = (await readAuditTail(process.env.HARNESS_AUDIT_LOG!, 50)).reverse().filter((record) => record.kind.startsWith("network."));
    if (records.length > 0 || i === 39) return records;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return [];
}

describe("egressPolicyFromEnv", () => {
  test("a missing, empty or unknown mode is internal (a standalone server); product reads the allow list", () => {
    expect(egressPolicyFromEnv({}).mode).toBe("internal");
    expect(egressPolicyFromEnv({ HARNESS_EGRESS_MODE: "" }).mode).toBe("internal");
    expect(egressPolicyFromEnv({ HARNESS_EGRESS_MODE: "Product" }).mode).toBe("internal");
    expect(egressPolicyFromEnv({ HARNESS_EGRESS_MODE: "product", HARNESS_EGRESS_ALLOW: " A.example.test, ,b.example.test " })).toEqual({
      mode: "product",
      hosts: ["a.example.test", "b.example.test"],
    });
    expect(egressPolicyFromEnv({ HARNESS_EGRESS_MODE: "product" })).toEqual({ mode: "product", hosts: [] });
  });
});

describe("isEgressAllowed", () => {
  const policy = { mode: "product" as const, hosts: ["project.example.test", "api.elevenlabs.io"] };
  test("matches the desktop matrix", () => {
    for (const url of ["http://127.0.0.1:8787/x", "http://localhost/", "ws://[::1]:9/", "https://project.example.test/a", "wss://api.elevenlabs.io/v1/convai/conversation", "data:text/plain,a", "file:///a"]) {
      expect(isEgressAllowed(policy, url)).toBe(true);
    }
    for (const url of ["https://example.com/", "http://project.example.test/", "https://project.example.test.evil.test/", "https://sub.project.example.test/", "garbage", ""]) {
      expect(isEgressAllowed(policy, url)).toBe(false);
    }
    expect(isEgressAllowed({ mode: "internal", hosts: [] }, "https://example.com/")).toBe(true);
  });
});

describe("product mode fetches", () => {
  test("externalFetch to a blocked host rejects egress_blocked and never reaches fetch", async () => {
    product();
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new Response("ok"); }) as unknown as typeof fetch;
    const error = await externalFetch("https://other.example.com/a?token=s1").catch((e) => e);
    expect(error).toBeInstanceOf(EgressBlockedError);
    expect((error as EgressBlockedError).code).toBe("egress_blocked");
    expect(String((error as Error).message)).not.toContain("s1");
    expect(calls).toBe(0);
    expect(await (await externalFetch("https://project.example.test/ok")).text()).toBe("ok");
    expect(calls).toBe(1);
  });

  test("runtimeDiagnosticFetch is checked the same way", async () => {
    product();
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new Response("ok"); }) as unknown as typeof fetch;
    await expect(runtimeDiagnosticFetch("https://other.example.com/")).rejects.toMatchObject({ code: "egress_blocked" });
    await expect(runtimeDiagnosticFetch(new Request("https://other.example.com/"))).rejects.toMatchObject({ code: "egress_blocked" });
    expect(calls).toBe(0);
  });

  test("loopbackFetch refuses a remote URL and allows loopback", async () => {
    product();
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new Response("ok"); }) as unknown as typeof fetch;
    await expect(loopbackFetch("https://remote.example.com/")).rejects.toMatchObject({ code: "egress_blocked" });
    expect(calls).toBe(0);
    expect(await (await loopbackFetch("http://127.0.0.1:1/x")).text()).toBe("ok");
    expect(calls).toBe(1);
  });

  test("internal mode passes everything through", async () => {
    globalThis.fetch = (async () => new Response("ok")) as unknown as typeof fetch;
    expect(await (await externalFetch("https://other.example.com/")).text()).toBe("ok");
    expect(await (await loopbackFetch("https://remote.example.com/")).text()).toBe("ok");
  });

  test("the transport probe never opens a socket to a blocked host", async () => {
    product();
    const probe = await probeCloudEndpointTransport({ endpointUrl: "https://other.example.com/mcp/agent", performProbe: true, timeoutMs: 500 });
    expect(probe.verifiedHandshake).toBe("failed");
    expect(probe.verifyErrorCode).toBe("egress_blocked");
  });
});

describe("managed MCP fetch", () => {
  test("refuses a blocked host before any request, and a redirect hop to one", async () => {
    product();
    await expect(createLocalManagedMcpGuardedFetch()("https://other.example.com/mcp")).rejects.toMatchObject({ code: "egress_blocked" });

    process.env.HARNESS_ALLOW_PRIVATE_MCP_URLS = "1";
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url ?? "");
      res.writeHead(302, { location: "https://blocked.example.com/next" }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      await expect(createLocalManagedMcpGuardedFetch()(`http://127.0.0.1:${port}/mcp`)).rejects.toMatchObject({ code: "egress_blocked" });
      expect(hits).toEqual(["/mcp"]);
    } finally {
      server.close();
    }
  });
});

describe("service hosts", () => {
  test("a service's hosts are allowed once granted and blocked again once revoked, for every egress path", async () => {
    product("project.example.test");
    const policy = egressPolicyFromEnv();
    const hooks = engineProxyHooks(policy);
    const serviceUrl = "https://mcp.service.example.test/mcp";
    expect(isEgressAllowed(policy, serviceUrl)).toBe(false);
    expect(hooks.isAllowed("mcp.service.example.test", 443)).toBe(false);
    expect(() => assertEgressAllowed(serviceUrl, "managed-mcp")).toThrow(EgressBlockedError);
    await expect(createLocalManagedMcpGuardedFetch()(serviceUrl)).rejects.toMatchObject({ code: "egress_blocked" });

    allowServiceHosts("notes", ["MCP.service.example.test", "auth.service.example.test"]);
    expect(allowedServiceHosts("notes")).toEqual(["auth.service.example.test", "mcp.service.example.test"]);
    expect(isEgressAllowed(policy, serviceUrl)).toBe(true);
    expect(isEgressAllowed(policy, "https://auth.service.example.test/token")).toBe(true);
    expect(isEgressAllowed(policy, "http://mcp.service.example.test/mcp")).toBe(false);
    expect(isEgressAllowed(policy, serviceUrl, { loopbackOnly: true })).toBe(false);
    expect(isEgressAllowed(policy, "https://unrelated.example.test/")).toBe(false);
    expect(hooks.isAllowed("mcp.service.example.test", 443)).toBe(true);
    expect(hooks.isAllowed("mcp.service.example.test", 8443)).toBe(false);
    expect(() => assertEgressAllowed(serviceUrl, "managed-mcp")).not.toThrow();

    revokeServiceHosts("notes");
    expect(allowedServiceHosts("notes")).toEqual([]);
    expect(isEgressAllowed(policy, serviceUrl)).toBe(false);
    expect(hooks.isAllowed("mcp.service.example.test", 443)).toBe(false);
  });

  test("a sign-in attempt may reach any host and records each host it touches", async () => {
    product("project.example.test");
    process.env.HARNESS_ALLOW_PRIVATE_MCP_URLS = "1";
    expect(isEgressAllowed(egressPolicyFromEnv(), "https://sign-in.example.test/", { alsoAllow: () => true })).toBe(true);
    const visited: string[] = [];
    const server = http.createServer((_req, res) => res.writeHead(200).end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const response = await createLocalManagedMcpGuardedFetch({ onHost: (host) => visited.push(host) })(`http://127.0.0.1:${port}/mcp`);
      expect(response.status).toBe(200);
      expect(visited).toEqual(["127.0.0.1"]);
    } finally {
      server.close();
    }
  });
});

describe("audit", () => {
  test("a blocked host is recorded once, with host and via only, never path or query", async () => {
    product();
    for (let i = 0; i < 3; i += 1) {
      expect(() => assertEgressAllowed("https://other.example.com/secret/path?token=s1", "server-fetch")).toThrow(EgressBlockedError);
    }
    assertEgressAllowed("https://project.example.test/rest/v1/x?apikey=s2", "server-fetch");
    assertEgressAllowed("http://127.0.0.1:8787/x", "server-fetch");
    const records = await networkRecords();
    expect(records.map((record) => [record.kind, record.detail])).toEqual([
      ["network.blocked", { host: "other.example.com", via: "server-fetch" }],
      ["network.egress", { host: "project.example.test", via: "server-fetch" }],
    ]);
    expect(JSON.stringify(records)).not.toMatch(/s1|s2|secret|apikey/);
  });
});

describe("productEngineEnv", () => {
  test("points the engine at the proxy, keeps loopback direct, turns web search off and keeps the user's proxy for shells", () => {
    const env = productEngineEnv("http://127.0.0.1:5555", { HTTPS_PROXY: "http://corp:3128", no_proxy: "internal", OPENCODE_EXPERIMENTAL: "1", EXA_API_KEY: "k", PATH: "x" });
    for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]) expect(env[name]).toBe("http://127.0.0.1:5555");
    expect(env.NO_PROXY).toBe("127.0.0.1,localhost,::1");
    expect(env.no_proxy).toBe("127.0.0.1,localhost,::1");
    for (const name of ["OPENCODE_EXPERIMENTAL", "OPENCODE_ENABLE_EXA", "OPENCODE_EXPERIMENTAL_EXA", "OPENCODE_ENABLE_PARALLEL", "OPENCODE_EXPERIMENTAL_PARALLEL"]) expect(env[name]).toBe("false");
    for (const name of ["OPENCODE_WEBSEARCH_PROVIDER", "EXA_API_KEY", "PARALLEL_API_KEY"]) expect(env[name]).toBe("");
    expect(JSON.parse(env.HARNESS_SHELL_PROXY_ENV ?? "")).toEqual({ HTTPS_PROXY: "http://corp:3128", no_proxy: "internal" });
    expect(env.PATH).toBeUndefined();
  });
});

describe("engineProxyHooks", () => {
  test("allows only port 443 on an allowed host and audits each decision once without a path", async () => {
    product("project.example.test");
    const hooks = engineProxyHooks(egressPolicyFromEnv());
    expect(hooks.isAllowed("project.example.test", 443)).toBe(true);
    expect(hooks.isAllowed("project.example.test", 8443)).toBe(false);
    expect(hooks.isAllowed("other.example.com", 443)).toBe(false);
    hooks.onDecision({ host: "other.example.com", port: 443, allowed: false });
    hooks.onDecision({ host: "other.example.com", port: 443, allowed: false });
    hooks.onDecision({ host: "project.example.test", port: 443, allowed: true });
    const records = await networkRecords();
    expect(records.map((record) => [record.kind, record.detail])).toEqual([
      ["network.blocked", { host: "other.example.com", via: "engine-proxy" }],
      ["network.egress", { host: "project.example.test", via: "engine-proxy" }],
    ]);
  });
});
