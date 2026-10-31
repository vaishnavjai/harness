import { describe, expect, test } from "bun:test";

import {
  assertNoSessionWideApproval,
  assertOpencodeProxyAllowed,
  normalizeOpencodeDirectory,
  proxyOpencodeRequest,
  scopeWorkspaceOpencodeRequest,
} from "./server.js";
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
