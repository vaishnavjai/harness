import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  createGatewayAuthPlugin,
  ENGINE_SECRET_HEADER,
  NOT_SIGNED_IN_BODY,
} from "./harness-gateway-auth-core.js";
import { BBFF_PROVIDER_ID } from "../gateway-session.js";
import { buildHarnessRuntimeConfigObjectFromSnapshot } from "../harness-runtime-config.js";

type ProviderConfig = { options?: Record<string, unknown> } & Record<string, unknown>;
type ConfigWithProviders = { provider?: Record<string, ProviderConfig> };
type ProviderFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

describe("harness-gateway-auth plugin", () => {
  test("the plugin module exports only its entry: OpenCode runs every exported function", async () => {
    const plugin = await import("./harness-gateway-auth.js");
    expect(Object.keys(plugin)).toEqual(["default"]);
  });

  test("registers and bundles the single-export runtime plugin", async () => {
    const config = buildHarnessRuntimeConfigObjectFromSnapshot({});
    expect(config.plugin).toContainEqual(expect.stringContaining("harness-gateway-auth"));
    const pkg = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
    expect(pkg.scripts.build).toContain("src/opencode-plugins/harness-gateway-auth.ts");
  });

  test("token is added to the outgoing model request with Authorization header", async () => {
    let capturedUrl = "";
    let capturedAuthHeader = "";
    let capturedEngineSecret: string | null = null;

    const mockModelFetch: ProviderFetch = async (input, init) => {
      capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      capturedAuthHeader = headers.get("authorization") ?? "";
      capturedEngineSecret = headers.get(ENGINE_SECRET_HEADER);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const plugin = createGatewayAuthPlugin({
      serverUrl: "http://127.0.0.1:4321",
      secret: "sec_12345",
      tokenFetchImpl: async () => Response.json({ accessToken: "token_abc123" }),
    });

    const hooks = await plugin();
    const config: ConfigWithProviders = {
      provider: {
        [BBFF_PROVIDER_ID]: {
          options: {
            baseURL: "https://example.test/v1",
            fetch: mockModelFetch,
          },
        },
      },
    };
    await hooks.config(config);

    const providerFetch = config.provider?.[BBFF_PROVIDER_ID]?.options?.fetch as ProviderFetch;
    expect(typeof providerFetch).toBe("function");

    const response = await providerFetch("https://example.test/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "google/gemini-3.8-flash" }),
    });

    expect(response.status).toBe(200);
    expect(capturedUrl).toBe("https://example.test/v1/chat/completions");
    expect(capturedAuthHeader).toBe("Bearer token_abc123");
    expect(capturedEngineSecret).toBeNull();
  });

  test("stale token is replaced after the 5s cache TTL using injectable clock", async () => {
    let currentTime = 1_000_000;
    let tokenToReturn = "token_initial";
    let tokenFetchCount = 0;

    const plugin = createGatewayAuthPlugin({
      serverUrl: "http://127.0.0.1:4321",
      secret: "sec_12345",
      now: () => currentTime,
      tokenFetchImpl: async () => {
        tokenFetchCount += 1;
        return Response.json({ accessToken: tokenToReturn });
      },
    });

    const hooks = await plugin();
    const config: ConfigWithProviders = {
      provider: {
        [BBFF_PROVIDER_ID]: {
          options: {},
        },
      },
    };
    await hooks.config(config);

    const providerFetch = config.provider?.[BBFF_PROVIDER_ID]?.options?.fetch as ProviderFetch;

    let outgoingAuth = "";
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        outgoingAuth = new Headers(init?.headers).get("authorization") ?? "";
        return new Response("ok", { status: 200 });
      },
      originalFetch,
    );

    try {
      // First call fetches token
      await providerFetch("https://example.test/model");
      expect(tokenFetchCount).toBe(1);
      expect(outgoingAuth).toBe("Bearer token_initial");

      // Advance time by 4 seconds (within 5s TTL)
      currentTime += 4_000;
      tokenToReturn = "token_second";
      await providerFetch("https://example.test/model");
      expect(tokenFetchCount).toBe(1); // Cached
      expect(outgoingAuth).toBe("Bearer token_initial");

      // Advance time past 5s TTL
      currentTime += 1_001; // total 5001ms elapsed
      await providerFetch("https://example.test/model");
      expect(tokenFetchCount).toBe(2); // Fetched fresh token
      expect(outgoingAuth).toBe("Bearer token_second");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("no token -> returns 401 with not_signed_in body and real fetch is NOT called", async () => {
    let realFetchCalled = false;
    const plugin = createGatewayAuthPlugin({
      serverUrl: "http://127.0.0.1:4321",
      secret: "sec_12345",
      tokenFetchImpl: async () => new Response("Not Found", { status: 404 }),
    });

    const hooks = await plugin();
    const config: ConfigWithProviders = {
      provider: {
        [BBFF_PROVIDER_ID]: {
          options: {
            fetch: (async (_input: RequestInfo | URL, _init?: RequestInit) => {
              realFetchCalled = true;
              return new Response("should not be reached");
            }) as ProviderFetch,
          },
        },
      },
    };
    await hooks.config(config);

    const providerFetch = config.provider?.[BBFF_PROVIDER_ID]?.options?.fetch as ProviderFetch;
    const response = await providerFetch("https://example.test/model");

    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.text()).toBe(NOT_SIGNED_IN_BODY);
    expect(realFetchCalled).toBe(false);
  });

  test("engine secret header is sent on the lookup and never forwarded to model endpoint", async () => {
    let secretSentOnLookup = "";
    let secretOnModelRequest: string | null = null;

    const plugin = createGatewayAuthPlugin({
      serverUrl: "http://127.0.0.1:4321",
      secret: "super-secret-engine-key",
      tokenFetchImpl: async (_input, init) => {
        secretSentOnLookup = new Headers(init?.headers).get(ENGINE_SECRET_HEADER) ?? "";
        return Response.json({ accessToken: "token_verified" });
      },
    });

    const hooks = await plugin();
    const config: ConfigWithProviders = {
      provider: {
        [BBFF_PROVIDER_ID]: {
          options: {
            fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
              const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
              secretOnModelRequest = headers.get(ENGINE_SECRET_HEADER);
              return new Response("ok");
            }) as ProviderFetch,
          },
        },
      },
    };
    await hooks.config(config);

    const providerFetch = config.provider?.[BBFF_PROVIDER_ID]?.options?.fetch as ProviderFetch;

    // Even if incoming request attempt includes the engine secret header
    await providerFetch(
      new Request("https://example.test/model", {
        headers: { [ENGINE_SECRET_HEADER]: "leaked-secret" },
      }),
    );

    expect(secretSentOnLookup).toBe("super-secret-engine-key");
    expect(secretOnModelRequest).toBeNull();
  });

  test("non-bbff provider is left untouched", async () => {
    const originalCustomFetch: ProviderFetch = async () => new Response("custom");
    const plugin = createGatewayAuthPlugin({
      serverUrl: "http://127.0.0.1:4321",
      secret: "sec_12345",
      tokenFetchImpl: async () => Response.json({ accessToken: "token_123" }),
    });

    const hooks = await plugin();
    const config: ConfigWithProviders = {
      provider: {
        openai: {
          options: {
            fetch: originalCustomFetch,
          },
        },
        anthropic: {
          options: {},
        },
      },
    };
    await hooks.config(config);

    expect(config.provider?.openai?.options?.fetch).toBe(originalCustomFetch);
    expect(config.provider?.anthropic?.options?.fetch).toBeUndefined();
  });

  test("composes cleanly when an existing fetch wrapper is present", async () => {
    let wrapperCalled = false;
    let authHeaderInWrapper = "";

    const existingQuotaLikeWrapper: ProviderFetch = async (input, init) => {
      wrapperCalled = true;
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      authHeaderInWrapper = headers.get("authorization") ?? "";
      return new Response("wrapper ok");
    };

    const plugin = createGatewayAuthPlugin({
      serverUrl: "http://127.0.0.1:4321",
      secret: "sec_12345",
      tokenFetchImpl: async () => Response.json({ accessToken: "token_composed" }),
    });

    const hooks = await plugin();
    const config: ConfigWithProviders = {
      provider: {
        [BBFF_PROVIDER_ID]: {
          options: {
            fetch: existingQuotaLikeWrapper,
          },
        },
      },
    };
    await hooks.config(config);

    const providerFetch = config.provider?.[BBFF_PROVIDER_ID]?.options?.fetch as ProviderFetch;
    const response = await providerFetch("https://example.test/model");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("wrapper ok");
    expect(wrapperCalled).toBe(true);
    expect(authHeaderInWrapper).toBe("Bearer token_composed");
  });
});
