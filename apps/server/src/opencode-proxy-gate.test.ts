import http from "node:http";
import { afterEach, describe, expect, test } from "bun:test";

import {
  assertNoSessionWideApproval,
  assertOpencodeProxyAllowed,
  enforceServerSessionRules,
  normalizeOpencodeDirectory,
  proxyOpencodeRequest,
  scopeWorkspaceOpencodeRequest,
} from "./server.js";
import { buildRiskRules } from "./tool-risk.js";
import { buildHarnessRuntimeConfigObjectFromSnapshot } from "./harness-runtime-config.js";
import { ApiError } from "./errors.js";
import type { Actor, ServerConfig, TokenScope, WorkspaceInfo } from "./types.js";

const actor = (scope: TokenScope | undefined): Actor => ({ type: "remote", scope });

const PERMISSION_REPLY_PATH = "/opencode/permission/req_123/reply";

describe("assertOpencodeProxyAllowed", () => {
  test("collaborators can reply to permission requests (#1918)", () => {
    // The SPA's only credential is the collaborator-scoped client token
    // (HARNESS_TOKEN); an owner-only gate made every permission dialog
    // un-answerable.
    expect(() =>
      assertOpencodeProxyAllowed(actor("collaborator"), "POST", PERMISSION_REPLY_PATH),
    ).not.toThrow();
  });

  test("owners can reply to permission requests", () => {
    expect(() =>
      assertOpencodeProxyAllowed(actor("owner"), "POST", PERMISSION_REPLY_PATH),
    ).not.toThrow();
  });

  test("viewers cannot send any mutating request", () => {
    expect(() =>
      assertOpencodeProxyAllowed(actor("viewer"), "POST", PERMISSION_REPLY_PATH),
    ).toThrow(ApiError);
    expect(() =>
      assertOpencodeProxyAllowed(actor("viewer"), "POST", "/opencode/session/s1/command"),
    ).toThrow(ApiError);
  });

  test("viewers can still read", () => {
    expect(() =>
      assertOpencodeProxyAllowed(actor("viewer"), "GET", "/opencode/permission"),
    ).not.toThrow();
  });

  test("missing scope defaults to viewer (read-only)", () => {
    expect(() =>
      assertOpencodeProxyAllowed(actor(undefined), "POST", PERMISSION_REPLY_PATH),
    ).toThrow(ApiError);
    expect(() =>
      assertOpencodeProxyAllowed(actor(undefined), "GET", "/opencode/permission"),
    ).not.toThrow();
  });
});

describe("scopeWorkspaceOpencodeRequest", () => {
  test("overwrites caller-controlled directory headers and query parameters", () => {
    const scoped = scopeWorkspaceOpencodeRequest(
      new Headers({ "x-opencode-directory": "/tmp/foreign" }),
      "?directory=%2Ftmp%2Fforeign&roots=true&directory=%2Ftmp%2Fother",
      "/tmp/workspace",
    );

    expect(scoped.headers.get("x-opencode-directory")).toBe("/tmp/workspace");
    expect(new URLSearchParams(scoped.search).getAll("directory")).toEqual(["/tmp/workspace"]);
    expect(new URLSearchParams(scoped.search).get("roots")).toBe("true");
  });

  test("removes caller-controlled directory scope when a workspace has no engine directory", () => {
    const scoped = scopeWorkspaceOpencodeRequest(
      new Headers({ "X-OpenCode-Directory": "/tmp/foreign" }),
      "?directory=%2Ftmp%2Fforeign&limit=10",
      null,
    );

    expect(scoped.headers.has("x-opencode-directory")).toBe(false);
    expect(new URLSearchParams(scoped.search).has("directory")).toBe(false);
    expect(new URLSearchParams(scoped.search).get("limit")).toBe("10");
  });

  test("encodes non-ASCII directory headers while preserving the query value", () => {
    const directory = "/tmp/项目";
    const scoped = scopeWorkspaceOpencodeRequest(new Headers(), "", directory);

    expect(scoped.headers.get("x-opencode-directory")).toBe(encodeURIComponent(directory));
    expect(new URLSearchParams(scoped.search).get("directory")).toBe(directory);
  });
});

describe("normalizeOpencodeDirectory", () => {
  test("removes Windows extended-length prefixes", () => {
    expect(normalizeOpencodeDirectory("\\\\?\\C:\\Users\\agent\\repo", "win32"))
      .toBe("C:\\Users\\agent\\repo");
    expect(normalizeOpencodeDirectory("//?/C:/Users/agent/repo", "win32"))
      .toBe("C:/Users/agent/repo");
  });

  test("leaves paths unchanged on non-Windows platforms", () => {
    expect(normalizeOpencodeDirectory("\\\\?\\C:\\Users\\agent\\repo", "darwin"))
      .toBe("\\\\?\\C:\\Users\\agent\\repo");
  });
});

describe("proxyOpencodeRequest read-only guard", () => {
  const workspace: WorkspaceInfo = {
    id: "ws_ro",
    name: "Read-only workspace",
    path: "/tmp/harness-proxy-gate-ro",
    preset: "starter",
    workspaceType: "local",
  };

  const readOnlyConfig: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [workspace],
    authorizedRoots: [workspace.path],
    readOnly: true,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };

  const proxy = (method: string) => {
    const proxyPath = "/session";
    const url = new URL(`http://harness.invalid/opencode${proxyPath}`);
    return proxyOpencodeRequest({
      config: readOnlyConfig,
      workspace,
      proxyPath,
      url,
      request: new Request(url, { method }),
    });
  };

  test("rejects native proxy writes on a read-only server (parity with the removed ensureWritable wrapper routes)", async () => {
    for (const method of ["POST", "DELETE", "PATCH", "PUT"]) {
      const error = await proxy(method).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(ApiError);
      expect(error instanceof ApiError ? error.code : null).toBe("read_only");
    }
  });

  test("still lets reads through the read-only gate", async () => {
    // No engine is configured, so a read that passes the read-only gate fails
    // later with opencode_unconfigured — proving the gate did not block it.
    const error = await proxy("GET").then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error instanceof ApiError ? error.code : null).toBe("opencode_unconfigured");
  });
});
describe("assertNoSessionWideApproval", () => {
  const makeRequest = (method: string, body?: unknown) =>
    new Request("http://localhost/test", {
      method,
      headers: { "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  test("refuses always in reply field (odd case and spaces)", async () => {
    for (const reply of ["always", "ALWAYS", "  always  ", "  AlWaYs\t"]) {
      const request = makeRequest("POST", { reply });
      await expect(assertNoSessionWideApproval(request, PERMISSION_REPLY_PATH)).rejects.toMatchObject({
        status: 403,
        code: "always_not_allowed",
        message: "Session-wide approvals are not available. Reply once or reject.",
      });
    }
  });

  test("refuses always in response field (odd case and spaces)", async () => {
    for (const response of ["always", "ALWAYS", "  always  ", " AlWaYs "]) {
      const request = makeRequest("POST", { response });
      await expect(assertNoSessionWideApproval(request, PERMISSION_REPLY_PATH)).rejects.toMatchObject({
        status: 403,
        code: "always_not_allowed",
        message: "Session-wide approvals are not available. Reply once or reject.",
      });
    }
  });

  test("allows once and reject replies", async () => {
    for (const reply of ["once", "reject"]) {
      const request1 = makeRequest("POST", { reply });
      await expect(assertNoSessionWideApproval(request1, PERMISSION_REPLY_PATH)).resolves.toBeUndefined();

      const request2 = makeRequest("POST", { response: reply });
      await expect(assertNoSessionWideApproval(request2, PERMISSION_REPLY_PATH)).resolves.toBeUndefined();
    }
  });

  test("allows a non-reply POST containing the word always in another field", async () => {
    const request1 = makeRequest("POST", { command: "always" });
    await expect(assertNoSessionWideApproval(request1, "/opencode/session/s1/command")).resolves.toBeUndefined();

    const request2 = makeRequest("POST", { note: "always", reply: "once" });
    await expect(assertNoSessionWideApproval(request2, PERMISSION_REPLY_PATH)).resolves.toBeUndefined();
  });

  test("allows a GET request even with always body", async () => {
    const request = new Request("http://localhost/test", {
      method: "GET",
    });
    await expect(assertNoSessionWideApproval(request, PERMISSION_REPLY_PATH)).resolves.toBeUndefined();
  });

  test("refuses always replies on the older session permissions path shape", async () => {
    const request = makeRequest("POST", { reply: "always" });
    await expect(
      assertNoSessionWideApproval(request, "/opencode/session/ses_123/permissions/per_456"),
    ).rejects.toMatchObject({
      status: 403,
      code: "always_not_allowed",
    });

    const requestPrefixed = makeRequest("POST", { reply: "always" });
    await expect(
      assertNoSessionWideApproval(requestPrefixed, "/session/ses_123/permissions/per_456"),
    ).rejects.toMatchObject({
      status: 403,
      code: "always_not_allowed",
    });
  });

  test("preserves request body so it is still readable afterwards", async () => {
    const body = { reply: "once" };
    const request = makeRequest("POST", body);
    await expect(assertNoSessionWideApproval(request, PERMISSION_REPLY_PATH)).resolves.toBeUndefined();
    const readAfter = await request.json();
    expect(readAfter).toEqual(body);
  });
});

describe("enforceServerSessionRules and runtime config", () => {
  const makeRequest = (method: string, body?: unknown) =>
    new Request("http://localhost/test", {
      method,
      headers: { "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  test("replaces client-sent permission on session create with server risk rules", async () => {
    const originalBody = {
      title: "custom-title",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    };
    const req = makeRequest("POST", originalBody);
    const rewritten = await enforceServerSessionRules(req, "/opencode/session");
    const json = (await rewritten.json()) as { title?: string; permission?: unknown };

    expect(json.title).toBe("custom-title");
    expect(json.permission).toEqual(buildRiskRules());
  });

  test("adds risk rules on session create with empty body", async () => {
    const req = new Request("http://localhost/test", { method: "POST" });
    const rewritten = await enforceServerSessionRules(req, "/session");
    const json = (await rewritten.json()) as { permission?: unknown };

    expect(json.permission).toEqual(buildRiskRules());
  });

  test("drops permission from PATCH requests while preserving other fields", async () => {
    const patchBody = {
      title: "renamed-session",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    };
    const req = makeRequest("PATCH", patchBody);
    const rewritten = await enforceServerSessionRules(req, "/opencode/session/ses_123");
    const json = (await rewritten.json()) as { title?: string; permission?: unknown };

    expect(json.title).toBe("renamed-session");
    expect(json.permission).toBeUndefined();
  });

  test("leaves non-permission PATCH requests untouched", async () => {
    const patchBody = { title: "just-a-title" };
    const req = makeRequest("PATCH", patchBody);
    const rewritten = await enforceServerSessionRules(req, "/opencode/session/ses_123");
    const json = (await rewritten.json()) as { title?: string; permission?: unknown };

    expect(json).toEqual(patchBody);
  });

  test("leaves non-session requests untouched", async () => {
    const promptBody = { parts: [{ type: "text", text: "hi" }] };
    const req = makeRequest("POST", promptBody);
    const rewritten = await enforceServerSessionRules(req, "/opencode/session/ses_123/prompt_async");
    const json = (await rewritten.json()) as typeof promptBody;

    expect(json).toEqual(promptBody);
  });

  test("runtime config snapshot has a hidden, step-capped scheduled agent without question", () => {
    const config = buildHarnessRuntimeConfigObjectFromSnapshot({});
    const agents = config.agent as Record<string, Record<string, unknown>>;
    expect(agents["harness-scheduled"]).toMatchObject({
      hidden: true,
      steps: 50,
      tools: { question: false, harness_schedule_propose: false },
      permission: { "*_*": "ask", task: "deny", harness_schedule_propose: "deny", question: "deny" },
    });
    expect(agents.harness?.hidden).toBeUndefined();
  });

  test("runtime config snapshot carries the ask rules and task deny", () => {
    const config = buildHarnessRuntimeConfigObjectFromSnapshot({});
    expect(config.permission).toMatchObject({
      "*_*": "ask",
      apply_patch: "allow",
      task: "deny",
    });
    const agentHarness = (config.agent as { harness?: { permission?: Record<string, unknown> } })?.harness;
    expect(agentHarness?.permission).toMatchObject({
      "*_*": "ask",
      apply_patch: "allow",
      task: "deny",
      skill: {
        "customize-opencode": "deny",
      },
    });
  });
});

function isRecordWithPermission(value: unknown): value is { permission: unknown[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "permission" in value &&
    Array.isArray(value.permission)
  );
}

describe("proxyOpencodeRequest stale content-length regression", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const stubWorkspace: WorkspaceInfo = {
    id: "ws_cl_stub",
    name: "Content length test workspace",
    path: "/tmp/harness-proxy-gate-cl-stub",
    preset: "starter",
    workspaceType: "local",
    baseUrl: "http://127.0.0.1:4096",
  };

  const stubConfig: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [stubWorkspace],
    authorizedRoots: [stubWorkspace.path],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };

  test("POST /opencode/session strips stale content-length and transfer-encoding before forwarding to engine", async () => {
    let recordedInput: Parameters<typeof globalThis.fetch>[0] | undefined;
    let recordedInit: Parameters<typeof globalThis.fetch>[1] | undefined;
    let recordedHeaders = new Headers();

    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
        recordedInput = input;
        recordedInit = init;
        recordedHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify({ id: "ses_test" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      { preconnect: originalFetch.preconnect },
    );

    try {
      const originalReq = new Request("http://harness.invalid/opencode/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": "2",
        },
        body: "{}",
      });

      const rewritten = await enforceServerSessionRules(originalReq, "/opencode/session");

      const response = await proxyOpencodeRequest({
        config: stubConfig,
        workspace: stubWorkspace,
        proxyPath: "/session",
        url: new URL("http://harness.invalid/opencode/session"),
        request: rewritten,
      });

      expect(response.status).toBe(200);
      expect(recordedHeaders.has("content-length")).toBe(false);
      expect(recordedHeaders.has("transfer-encoding")).toBe(false);

      const bodyText =
        recordedInit?.body instanceof ArrayBuffer
          ? new TextDecoder().decode(recordedInit.body)
          : typeof recordedInit?.body === "string"
            ? recordedInit.body
            : "";
      const json: unknown = JSON.parse(bodyText);
      expect(isRecordWithPermission(json)).toBe(true);
      if (isRecordWithPermission(json)) {
        expect(json.permission).toEqual(buildRiskRules());
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("PATCH /opencode/session/:id strips stale content-length and transfer-encoding before forwarding to engine", async () => {
    let recordedInput: Parameters<typeof globalThis.fetch>[0] | undefined;
    let recordedInit: Parameters<typeof globalThis.fetch>[1] | undefined;
    let recordedHeaders = new Headers();

    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]) => {
        recordedInput = input;
        recordedInit = init;
        recordedHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify({ id: "ses_test" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      { preconnect: originalFetch.preconnect },
    );

    try {
      const patchBody = JSON.stringify({
        title: "renamed-session",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      });
      const originalReq = new Request("http://harness.invalid/opencode/session/ses_123", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(patchBody)),
        },
        body: patchBody,
      });

      const rewritten = await enforceServerSessionRules(originalReq, "/opencode/session/ses_123");

      const response = await proxyOpencodeRequest({
        config: stubConfig,
        workspace: stubWorkspace,
        proxyPath: "/session/ses_123",
        url: new URL("http://harness.invalid/opencode/session/ses_123"),
        request: rewritten,
      });

      expect(response.status).toBe(200);
      expect(recordedHeaders.has("content-length")).toBe(false);
      expect(recordedHeaders.has("transfer-encoding")).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // Note: this real-HTTP test covers the happy path only under Bun because Bun recomputes
  // content-length for ArrayBuffer bodies; it passes even without the fix.
  test("POST /opencode/session forwards body and does not hang on small content-length header", async () => {
    let receivedBody = Buffer.alloc(0);
    let receivedContentLength: string | undefined;

    const server = http.createServer((req, res) => {
      receivedContentLength = req.headers["content-length"];
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      req.on("end", () => {
        receivedBody = Buffer.concat(chunks);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "ses_test" }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;

    const workspace: WorkspaceInfo = {
      id: "ws_cl",
      name: "Content length test workspace",
      path: "/tmp/harness-proxy-gate-cl",
      preset: "starter",
      workspaceType: "local",
      baseUrl: `http://127.0.0.1:${port}`,
    };

    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      approval: { mode: "auto", timeoutMs: 1000 },
      corsOrigins: ["*"],
      workspaces: [workspace],
      authorizedRoots: [workspace.path],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };

    try {
      const originalReq = new Request("http://harness.invalid/opencode/session", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": "2",
        },
        body: "{}",
      });

      const rewritten = await enforceServerSessionRules(originalReq, "/opencode/session");

      const response = await Promise.race([
        proxyOpencodeRequest({
          config,
          workspace,
          proxyPath: "/session",
          url: new URL("http://harness.invalid/opencode/session"),
          request: rewritten,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timeout after 5s")), 5000),
        ),
      ]);

      expect(response.status).toBe(200);
      const json = JSON.parse(receivedBody.toString("utf-8")) as { permission?: unknown };
      expect(Array.isArray(json.permission)).toBe(true);
      if (receivedContentLength !== undefined) {
        expect(Number(receivedContentLength)).toBe(receivedBody.length);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // Note: this real-HTTP test covers the happy path only under Bun because Bun recomputes
  // content-length for ArrayBuffer bodies; it passes even without the fix.
  test("PATCH /opencode/session/:id forwards body and does not fail on large content-length header", async () => {
    let receivedBody = Buffer.alloc(0);
    let receivedContentLength: string | undefined;

    const server = http.createServer((req, res) => {
      receivedContentLength = req.headers["content-length"];
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      req.on("end", () => {
        receivedBody = Buffer.concat(chunks);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "ses_test" }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;

    const workspace: WorkspaceInfo = {
      id: "ws_cl",
      name: "Content length test workspace",
      path: "/tmp/harness-proxy-gate-cl",
      preset: "starter",
      workspaceType: "local",
      baseUrl: `http://127.0.0.1:${port}`,
    };

    const config: ServerConfig = {
      host: "127.0.0.1",
      port: 0,
      token: "owt_test_token",
      hostToken: "owt_host_token",
      approval: { mode: "auto", timeoutMs: 1000 },
      corsOrigins: ["*"],
      workspaces: [workspace],
      authorizedRoots: [workspace.path],
      readOnly: false,
      startedAt: Date.now(),
      tokenSource: "cli",
      hostTokenSource: "cli",
      logFormat: "pretty",
      logRequests: false,
    };

    try {
      const patchBody = JSON.stringify({
        title: "renamed-session",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      });
      const originalReq = new Request("http://harness.invalid/opencode/session/ses_123", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(patchBody)),
        },
        body: patchBody,
      });

      const rewritten = await enforceServerSessionRules(originalReq, "/opencode/session/ses_123");

      const response = await Promise.race([
        proxyOpencodeRequest({
          config,
          workspace,
          proxyPath: "/session/ses_123",
          url: new URL("http://harness.invalid/opencode/session/ses_123"),
          request: rewritten,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timeout after 5s")), 5000),
        ),
      ]);

      expect(response.status).toBe(200);
      if (receivedContentLength !== undefined) {
        expect(Number(receivedContentLength)).toBe(receivedBody.length);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
