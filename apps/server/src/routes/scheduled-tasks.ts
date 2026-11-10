import { ApiError } from "../errors.js";
import { scheduledTasksForConfig } from "../scheduled-tasks.js";
import type { ServerConfig, TokenScope } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

type JsonResponse = (data: unknown, status?: number) => Response;

interface RegisterScheduledTaskRoutesOptions {
  routes: Route[];
  config: ServerConfig;
  jsonResponse: JsonResponse;
  readJsonBody: (request: Request) => Promise<Record<string, unknown>>;
  ensureWritable: (config: ServerConfig) => void;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
}

const PROPOSAL_ID = /^stp_[A-Za-z0-9-]{1,64}$/;

export function registerScheduledTaskRoutes(options: RegisterScheduledTaskRoutesOptions): void {
  const { routes, config, jsonResponse, readJsonBody, ensureWritable, requireClientScope } = options;
  const service = () => {
    const found = scheduledTasksForConfig(config);
    if (!found) throw new ApiError(409, "scheduled_tasks_unavailable", "Scheduled tasks are not available in this app");
    return found;
  };
  const write = (ctx: RequestContext) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    return service();
  };

  addRoute(routes, "GET", "/scheduled-tasks", "client", async () => jsonResponse(service().list()));

  addRoute(routes, "POST", "/scheduled-tasks/proposals/:proposalId", "client", async (ctx) => {
    const tasks = write(ctx);
    if (!PROPOSAL_ID.test(ctx.params.proposalId ?? "")) throw new ApiError(400, "invalid_payload", "Invalid proposal id");
    const body = await readJsonBody(ctx.request);
    const decision = body.decision;
    if (decision !== "save" && decision !== "cancel") throw new ApiError(400, "invalid_payload", "decision must be save or cancel");
    if (typeof body.workspaceId !== "string" || !body.workspaceId) throw new ApiError(400, "invalid_payload", "workspaceId is required");
    return jsonResponse(await tasks.decide(ctx.params.proposalId!, {
      decision,
      proposal: body.proposal,
      workspaceId: body.workspaceId,
      ...(typeof body.sourceSessionId === "string" ? { sourceSessionId: body.sourceSessionId } : {}),
    }));
  });

  addRoute(routes, "POST", "/scheduled-tasks/:taskId/run", "client", async (ctx) => {
    await write(ctx).runNow(ctx.params.taskId!);
    return jsonResponse({ queued: true }, 202);
  });

  addRoute(routes, "PATCH", "/scheduled-tasks/:taskId", "client", async (ctx) => {
    const tasks = write(ctx);
    const body = await readJsonBody(ctx.request);
    if (typeof body.paused !== "boolean") throw new ApiError(400, "invalid_payload", "paused must be true or false");
    return jsonResponse(await tasks.setPaused(ctx.params.taskId!, body.paused));
  });

  addRoute(routes, "DELETE", "/scheduled-tasks/:taskId", "client", async (ctx) => {
    await write(ctx).remove(ctx.params.taskId!);
    return new Response(null, { status: 204 });
  });
}
