import { ApiError } from "../errors.js";
import { resolveServiceCandidates } from "../service-catalog.js";
import type { ServiceConnections } from "../service-connections.js";
import type { ServerConfig, TokenScope } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

interface RegisterServiceConnectionRoutesOptions {
  routes: Route[];
  config: ServerConfig;
  jsonResponse: (data: unknown, status?: number) => Response;
  readJsonBody: (request: Request) => Promise<Record<string, unknown>>;
  ensureWritable: (config: ServerConfig) => void;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
  serviceConnections: ServiceConnections;
}

const MAX_SERVICE_LENGTH = 200;
const MAX_URL_LENGTH = 2048;

export function registerServiceConnectionRoutes(options: RegisterServiceConnectionRoutesOptions): void {
  const { routes, config, jsonResponse, readJsonBody, ensureWritable, requireClientScope, serviceConnections } = options;
  const requireWrite = (ctx: RequestContext) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
  };

  addRoute(routes, "GET", "/service-connections/resolve", "client", async (ctx) => {
    const param = (name: string, max: number) => {
      const value = (ctx.url.searchParams.get(name) ?? "").trim();
      if (value.length > max) throw new ApiError(400, "invalid_payload", `${name} is too long`);
      return value;
    };
    const service = param("service", MAX_SERVICE_LENGTH);
    const url = param("url", MAX_URL_LENGTH);
    const website = param("website", MAX_URL_LENGTH);
    if (!service && !url && !website) throw new ApiError(400, "invalid_payload", "Give a service, an MCP link or a website");
    return jsonResponse({ candidates: await resolveServiceCandidates({ service, url, website }) });
  });

  addRoute(routes, "GET", "/service-connections", "client", async () =>
    jsonResponse({ connections: await serviceConnections.list() }));

  addRoute(routes, "POST", "/service-connections", "client", async (ctx) => {
    requireWrite(ctx);
    return jsonResponse(await serviceConnections.connect(await readJsonBody(ctx.request)));
  });

  addRoute(routes, "DELETE", "/service-connections/:name", "client", async (ctx) => {
    requireWrite(ctx);
    await serviceConnections.disconnect(ctx.params.name ?? "");
    return new Response(null, { status: 204 });
  });
}
