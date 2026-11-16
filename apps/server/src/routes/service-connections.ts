import { ApiError } from "../errors.js";
import { resolveServiceCandidates } from "../service-catalog.js";
import { addRoute, type Route } from "./registry.js";

interface RegisterServiceConnectionRoutesOptions {
  routes: Route[];
  jsonResponse: (data: unknown, status?: number) => Response;
}

const MAX_SERVICE_LENGTH = 200;
const MAX_URL_LENGTH = 2048;

export function registerServiceConnectionRoutes({ routes, jsonResponse }: RegisterServiceConnectionRoutesOptions): void {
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
}
