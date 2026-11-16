/**
 * Loopback forwarder for BBFF-hosted MCPs (today: the calendar). The engine
 * calls it with a per-launch HMAC bearer; it forwards the body to the Supabase
 * edge function with the signed-in user's access token. Neither token, and no
 * body, is ever logged.
 */
import { gatewayToken, authorizeLocalManagedMcpGateway } from "./local-managed-mcp.js";
import { gatewaySession } from "./gateway-session.js";
import { parseGatewayBaseUrl } from "./harness-runtime-config.js";
import { serverOrigin } from "./local-managed-mcp.js";
import { externalFetch } from "./server-fetch.js";
import type { ServerConfig } from "./types.js";

export const BBFF_MCP_FUNCTIONS: Record<string, string> = { calendar: "bbff-calendar-mcp" };
/** Fixed "workspace" for the HMAC: these MCPs are global, not per workspace. */
const BBFF_MCP_SCOPE = "bbff-global";
const FORWARD_TIMEOUT_MS = 30_000;
export const SIGN_IN_MESSAGE = "Sign in to BBFF to use the calendar.";
export const UPSTREAM_FAILED_MESSAGE = "The BBFF calendar could not be reached. Try again.";

export const BBFF_CALENDAR_MCP_NAME = "bbff-calendar";

export function bbffMcpToken(config: ServerConfig, name: string): string {
  return gatewayToken(config, BBFF_MCP_SCOPE, name);
}

/** `.../functions/v1/bbff-model` becomes `.../functions/v1`. */
export function bbffFunctionsBase(): string | null {
  const model = parseGatewayBaseUrl(process.env.HARNESS_GATEWAY_BASE_URL);
  return model ? model.replace(/\/[^/]+$/, "") : null;
}

/**
 * Engine registration for the BBFF-hosted MCPs. Empty until the person is
 * signed in, so the engine never connects before the forwarder has a token.
 */
export function bbffMcpRuntimeEntries(config: ServerConfig): Record<string, Record<string, unknown>> {
  if (!bbffFunctionsBase() || !gatewaySession.get()) return {};
  return {
    [BBFF_CALENDAR_MCP_NAME]: {
      type: "remote",
      url: `${serverOrigin(config)}/mcp/bbff/calendar`,
      headers: { Authorization: `Bearer ${bbffMcpToken(config, "calendar")}` },
      oauth: false,
      enabled: true,
    },
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function requestId(request: Request): Promise<unknown> {
  try {
    const body = await request.clone().json() as { id?: unknown };
    return body && typeof body === "object" ? body.id : undefined;
  } catch {
    return undefined;
  }
}

export async function handleBbffMcpGateway(
  config: ServerConfig,
  request: Request,
  name: string,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = externalFetch,
): Promise<Response> {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  if (host !== `127.0.0.1:${config.port}` && host !== `localhost:${config.port}`) {
    return json(403, { error: "forbidden_host" });
  }
  if (!authorizeLocalManagedMcpGateway(config, request, BBFF_MCP_SCOPE, name)) {
    return json(401, { error: "unauthorized" });
  }
  if (request.method !== "POST") {
    // No standalone SSE stream: Streamable HTTP says answer 405.
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  const fn = Object.hasOwn(BBFF_MCP_FUNCTIONS, name) ? BBFF_MCP_FUNCTIONS[name] : undefined;
  if (!fn) return json(404, { error: "not_found" });

  const base = bbffFunctionsBase();
  const userToken = gatewaySession.get();
  if (!base || !userToken) {
    const id = await requestId(request);
    // A notification has no id and expects no reply body.
    if (id === undefined) return new Response(null, { status: 202 });
    return json(200, { jsonrpc: "2.0", id, error: { code: -32001, message: SIGN_IN_MESSAGE } });
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${userToken}` };
  for (const key of ["content-type", "accept", "mcp-protocol-version"]) {
    const value = request.headers.get(key);
    if (value) headers[key] = value;
  }
  try {
    const upstream = await fetchImpl(`${base}/${fn}`, {
      method: "POST",
      headers,
      body: await request.text(),
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    });
    const out = new Headers();
    const type = upstream.headers.get("content-type");
    if (type) out.set("content-type", type);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch {
    return json(502, { error: "upstream_failed", message: UPSTREAM_FAILED_MESSAGE });
  }
}
