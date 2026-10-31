// Helpers for the harness-gateway-auth engine plugin. Kept out of the plugin
// entry because OpenCode calls every function a plugin module exports.

import { BBFF_PROVIDER_ID } from "../gateway-session.js";

export const ENGINE_SECRET_HEADER = "x-harness-engine-secret";
export const TOKEN_CACHE_TTL_MS = 5_000;
export const REQUEST_TIMEOUT_MS = 5_000;

export const NOT_SIGNED_IN_BODY = JSON.stringify({
  error: {
    message: "not_signed_in",
    type: "invalid_request_error",
  },
});

type ProviderConfig = { options?: Record<string, unknown> } & Record<string, unknown>;
type EngineConfig = { provider?: Record<string, ProviderConfig> };

export type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type GatewayAuthPluginInput = {
  serverUrl: string;
  secret: string;
  tokenFetchImpl?: FetchFn;
  now?: () => number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLoopbackUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export function createGatewayAuthPlugin(input: GatewayAuthPluginInput) {
  let cached: { token: string | null; fetchedAt: number } | null = null;

  async function resolveGatewayToken(): Promise<string | null> {
    const clock = input.now ?? Date.now;
    const currentTime = clock();
    if (cached && currentTime - cached.fetchedAt < TOKEN_CACHE_TTL_MS) {
      return cached.token;
    }

    const base = input.serverUrl.replace(/\/+$/, "");
    if (!base || !input.secret || !isLoopbackUrl(base)) {
      cached = { token: null, fetchedAt: currentTime };
      return null;
    }

    try {
      const fetchImpl = input.tokenFetchImpl ?? fetch;
      const response = await fetchImpl(`${base}/engine/gateway-token`, {
        headers: { [ENGINE_SECRET_HEADER]: input.secret },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        cached = { token: null, fetchedAt: currentTime };
        return null;
      }
      const body: unknown = await response.json();
      if (!isRecord(body) || typeof body.accessToken !== "string" || !body.accessToken) {
        cached = { token: null, fetchedAt: currentTime };
        return null;
      }
      cached = { token: body.accessToken, fetchedAt: currentTime };
      return body.accessToken;
    } catch {
      cached = { token: null, fetchedAt: currentTime };
      return null;
    }
  }

  return async () => ({
    config: async (config: EngineConfig) => {
      for (const [id, provider] of Object.entries(config.provider ?? {})) {
        if (id !== BBFF_PROVIDER_ID) continue;
        if (!isRecord(provider)) continue;
        provider.options ??= {};
        if (!isRecord(provider.options)) continue;
        const options = provider.options;
        const existingFetch = typeof options.fetch === "function" ? (options.fetch as FetchFn) : null;

        options.fetch = async (reqInput: RequestInfo | URL, reqInit?: RequestInit): Promise<Response> => {
          const token = await resolveGatewayToken();
          if (!token) {
            return new Response(NOT_SIGNED_IN_BODY, {
              status: 401,
              headers: { "content-type": "application/json" },
            });
          }

          const underlyingFetch = existingFetch ?? (globalThis.fetch as FetchFn);
          let finalInput: RequestInfo | URL = reqInput;
          let finalInit: RequestInit | undefined = reqInit;

          if (reqInput instanceof Request) {
            const headers = new Headers(reqInput.headers);
            if (reqInit?.headers) {
              new Headers(reqInit.headers).forEach((v, k) => headers.set(k, v));
            }
            headers.set("authorization", `Bearer ${token}`);
            headers.delete(ENGINE_SECRET_HEADER);
            finalInput = new Request(reqInput, { ...reqInit, headers });
            finalInit = undefined;
          } else {
            const headers = new Headers(reqInit?.headers);
            headers.set("authorization", `Bearer ${token}`);
            headers.delete(ENGINE_SECRET_HEADER);
            finalInit = { ...reqInit, headers };
          }

          return underlyingFetch(finalInput, finalInit);
        };
      }
    },
  });
}
