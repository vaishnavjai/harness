import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import { startServer } from "./server.js";
import {
  ENGINE_PROVIDER_KEYS_HEADER,
  ENGINE_PROVIDER_KEYS_SECRET,
} from "./provider-key-vault.js";
import {
  gatewaySession,
  isValidGatewayAccessToken,
  MAX_GATEWAY_TOKEN_LENGTH,
} from "./gateway-session.js";
import type { ServerConfig } from "./types.js";

const CLIENT_TOKEN = "hwt_gw_client_token";
const HOST_TOKEN = "hwt_gw_host_token";
const roots: string[] = [];
const stops: Array<() => void | Promise<void>> = [];

async function tempRoot() {
  const root = await mkdtemp(join(tmpdir(), "harness-gw-session-"));
  roots.push(root);
  return root;
}

function serverConfig(root: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    configPath: join(root, "server.json"),
    token: CLIENT_TOKEN,
    hostToken: HOST_TOKEN,
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: true,
  };
}

afterEach(async () => {
  gatewaySession.clear();
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop() ?? "", { recursive: true, force: true });
});

describe("gatewaySession pure unit tests", () => {
  test("holds token in memory, returns it, and clears cleanly", () => {
    gatewaySession.clear();
    expect(gatewaySession.get()).toBeNull();

    gatewaySession.set("initial-token-123");
    expect(gatewaySession.get()).toBe("initial-token-123");

    gatewaySession.clear();
    expect(gatewaySession.get()).toBeNull();
  });

  test("rejects non-string or empty or oversize tokens", () => {
    expect(isValidGatewayAccessToken("")).toBe(false);
    expect(isValidGatewayAccessToken("   ")).toBe(false);
    expect(isValidGatewayAccessToken(null)).toBe(false);
    expect(isValidGatewayAccessToken(undefined)).toBe(false);
    expect(isValidGatewayAccessToken(12345)).toBe(false);
    expect(isValidGatewayAccessToken({})).toBe(false);
    expect(isValidGatewayAccessToken("valid-token")).toBe(true);

    const maxToken = "a".repeat(MAX_GATEWAY_TOKEN_LENGTH);
    expect(isValidGatewayAccessToken(maxToken)).toBe(true);

    const oversize = "a".repeat(MAX_GATEWAY_TOKEN_LENGTH + 1);
    expect(isValidGatewayAccessToken(oversize)).toBe(false);

    expect(() => gatewaySession.set("")).toThrow("Invalid gateway access token");
    expect(() => gatewaySession.set(oversize)).toThrow("Invalid gateway access token");
  });
});

describe("gateway session server routes", () => {
  test("lifecycle: set, engine-get, clear, rejection, validation, and zero token logging", async () => {
    const config = serverConfig(await tempRoot());

    // Intercept stdout to verify the token is never logged
    const loggedLines: string[] = [];
    const originalStdoutWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: any, ...args: any[]) => {
      const line = typeof chunk === "string" ? chunk : chunk?.toString?.("utf8") ?? "";
      loggedLines.push(line);
      return originalStdoutWrite(chunk, ...args);
    }) as any;

    try {
      const server = await startServer(config);
      stops.push(() => server.stop());
      const base = `http://127.0.0.1:${server.port}`;
      const client = {
        authorization: `Bearer ${CLIENT_TOKEN}`,
        "content-type": "application/json",
      };

      const SENSITIVE_TOKEN = "secret-gateway-access-token-998877665544";

      // 1. Initial GET /engine/gateway-token with valid engine secret returns 404 when none set
      const initialEngineGet = await fetch(`${base}/engine/gateway-token`, {
        headers: { [ENGINE_PROVIDER_KEYS_HEADER]: ENGINE_PROVIDER_KEYS_SECRET },
      });
      expect(initialEngineGet.status).toBe(404);
      expect(initialEngineGet.headers.get("cache-control")).toBe("no-store");

      // 2. PUT without valid client token is rejected (401)
      const putUnauthenticated = await fetch(`${base}/gateway-session`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accessToken: SENSITIVE_TOKEN }),
      });
      expect(putUnauthenticated.status).toBe(401);

      const putWrongClient = await fetch(`${base}/gateway-session`, {
        method: "PUT",
        headers: {
          authorization: "Bearer wrong-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ accessToken: SENSITIVE_TOKEN }),
      });
      expect(putWrongClient.status).toBe(401);

      // 3. PUT with invalid body: non-string token -> 400
      const putNonString = await fetch(`${base}/gateway-session`, {
        method: "PUT",
        headers: client,
        body: JSON.stringify({ accessToken: 12345 }),
      });
      expect(putNonString.status).toBe(400);

      // 4. PUT with invalid body: empty token -> 400
      const putEmpty = await fetch(`${base}/gateway-session`, {
        method: "PUT",
        headers: client,
        body: JSON.stringify({ accessToken: "" }),
      });
      expect(putEmpty.status).toBe(400);

      // 5. PUT with invalid body: oversize token (>8192) -> 400
      const putOversize = await fetch(`${base}/gateway-session`, {
        method: "PUT",
        headers: client,
        body: JSON.stringify({ accessToken: "x".repeat(8193) }),
      });
      expect(putOversize.status).toBe(400);

      // 6. Valid PUT /gateway-session returns 204
      const putValid = await fetch(`${base}/gateway-session`, {
        method: "PUT",
        headers: client,
        body: JSON.stringify({ accessToken: SENSITIVE_TOKEN }),
      });
      expect(putValid.status).toBe(204);

      // 7. Engine GET with wrong or missing engine secret -> rejected like provider-keys (401)
      expect((await fetch(`${base}/engine/gateway-token`)).status).toBe(401);
      expect(
        (
          await fetch(`${base}/engine/gateway-token`, {
            headers: { authorization: `Bearer ${CLIENT_TOKEN}` },
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await fetch(`${base}/engine/gateway-token`, {
            headers: { [ENGINE_PROVIDER_KEYS_HEADER]: "wrong-secret" },
          })
        ).status,
      ).toBe(401);

      // 8. Engine GET with valid engine secret returns { accessToken } with Cache-Control: no-store
      const engineGet = await fetch(`${base}/engine/gateway-token`, {
        headers: { [ENGINE_PROVIDER_KEYS_HEADER]: ENGINE_PROVIDER_KEYS_SECRET },
      });
      expect(engineGet.status).toBe(200);
      expect(engineGet.headers.get("cache-control")).toBe("no-store");
      expect(await engineGet.json()).toEqual({ accessToken: SENSITIVE_TOKEN });

      // 9. DELETE /gateway-session returns 204
      const deleteResp = await fetch(`${base}/gateway-session`, {
        method: "DELETE",
        headers: client,
      });
      expect(deleteResp.status).toBe(204);

      // 10. After DELETE, engine GET returns 404
      const engineGetAfterClear = await fetch(`${base}/engine/gateway-token`, {
        headers: { [ENGINE_PROVIDER_KEYS_HEADER]: ENGINE_PROVIDER_KEYS_SECRET },
      });
      expect(engineGetAfterClear.status).toBe(404);
      expect(engineGetAfterClear.headers.get("cache-control")).toBe("no-store");

      // 11. Assert that SENSITIVE_TOKEN never appears in any logged line
      const leakedLine = loggedLines.find((line) => line.includes(SENSITIVE_TOKEN));
      expect(leakedLine).toBeUndefined();
    } finally {
      process.stdout.write = originalStdoutWrite;
    }
  });
});
