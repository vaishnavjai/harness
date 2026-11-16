import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { autoModeStore } from "./auto-mode.js";
import { clearEnginePoolForConfig, computeEngineConfigFingerprint, type EngineSpawnTemplate } from "./engine-pool.js";
import type { ManagedOpencodeServer } from "./managed-opencode.js";
import { publishServerEvent, serverEventSubscriberCount } from "./server-events.js";
import { createEnginePoolForConfig, registerTrustedOpencodeProcess, startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };
type Frame = { type?: string; properties?: Record<string, unknown> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];
const AUTO_SESSION = "ses_flag_auto";
const MANUAL_SESSION = "ses_flag_manual";

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }).catch(() => undefined);
  autoModeStore.disable(AUTO_SESSION);
  autoModeStore.disable(MANUAL_SESSION);
});

const ask = (id: string, sessionID: string, patterns: string[]) => ({
  id, sessionID, permission: "bash", patterns, metadata: {}, always: [],
});

function startMockEngine(pending: unknown[]) {
  const encoder = new TextEncoder();
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/event") {
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            controller.enqueue(encoder.encode("data: {}\n\n"));
            streams.push(controller);
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      if (url.pathname === "/permission") return Response.json(pending);
      if (url.pathname === "/session/status") return Response.json({});
      if (url.pathname === "/session") return Response.json([]);
      if (url.pathname === "/mcp") return Response.json({});
      if (url.pathname === "/instance/dispose") return Response.json({ disposed: true });
      return Response.json({ code: "not_found", message: "Not found" }, { status: 404 });
    },
  }) as Served;
  stops.push(() => server.stop(true));
  return {
    url: `http://127.0.0.1:${server.port}`,
    emit: (event: Frame) => {
      for (const stream of streams) stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
  };
}

function syntheticManagedHandle(url: string): ManagedOpencodeServer {
  return {
    url,
    username: "flag-user",
    password: "flag-pass",
    pid: null,
    execution: { command: "opencode", args: [], cwd: "/", env: [] },
    isAlive: () => true,
    close: async () => undefined,
  };
}

async function startHarness(pending: unknown[] = []) {
  const root = await mkdtemp(join(tmpdir(), "harness-auto-answer-flag-"));
  roots.push(root);
  await mkdir(join(root, ".opencode"), { recursive: true });
  const engine = startMockEngine(pending);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [{ id: "ws_flag", name: "Flag", path: root, preset: "starter", workspaceType: "local", baseUrl: engine.url }],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  registerTrustedOpencodeProcess(config, { baseUrl: engine.url, identity: "test-auto-answer-flag", isAlive: () => true });
  const runtimeConfigPath = join(root, ".opencode", "runtime-config.json");
  await writeFile(runtimeConfigPath, "{}\n", "utf8");
  const template: EngineSpawnTemplate = { cwd: root, runtimeConfigPath, env: {}, reservedPorts: () => [] };
  const pool = createEnginePoolForConfig({
    config,
    template,
    handle: syntheticManagedHandle(engine.url),
    fingerprint: await computeEngineConfigFingerprint(template),
    registryId: null,
    trustedIdentity: null,
  });
  stops.push(async () => {
    clearEnginePoolForConfig(config);
    await pool.disposeAll();
  });
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  const base = `http://127.0.0.1:${server.port}/workspace/ws_flag/opencode`;
  const headers = { Authorization: `Bearer ${config.token}` };
  return { engine, base, headers };
}

async function openStream(harness: Awaited<ReturnType<typeof startHarness>>) {
  const controller = new AbortController();
  const response = await fetch(`${harness.base}/event`, {
    headers: { ...harness.headers, Accept: "text/event-stream" },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const next = async (): Promise<Frame> => {
    for (;;) {
      const end = buffered.indexOf("\n\n");
      if (end >= 0) {
        const frame = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        const parsed = JSON.parse(frame.replace(/^data: /, "")) as Frame;
        if (parsed.type !== undefined && parsed.type !== "server.heartbeat") return parsed;
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) throw new Error("stream ended");
      buffered += decoder.decode(chunk.value, { stream: true });
    }
  };
  const close = async () => {
    controller.abort();
    await reader.cancel().catch(() => undefined);
  };
  stops.push(close);
  return { next, close };
}

describe("asks the server will answer itself are flagged", () => {
  test("a primary ask in an auto-mode chat streams with harnessAutoAnswer; an ask left to the person does not", async () => {
    autoModeStore.enable(AUTO_SESSION);
    const harness = await startHarness();
    const stream = await openStream(harness);

    harness.engine.emit({ type: "permission.asked", properties: ask("per_safe", AUTO_SESSION, ["ls"]) });
    harness.engine.emit({ type: "permission.asked", properties: ask("per_delete", AUTO_SESSION, ["rm -rf build"]) });
    harness.engine.emit({ type: "permission.asked", properties: ask("per_manual", MANUAL_SESSION, ["ls"]) });

    const frames = [await stream.next(), await stream.next(), await stream.next()];
    const flagOf = (id: string) => frames.find((frame) => frame.properties?.id === id)?.properties?.harnessAutoAnswer;
    expect(flagOf("per_safe")).toBe(true);
    expect(flagOf("per_delete")).toBeUndefined();
    expect(flagOf("per_manual")).toBeUndefined();
  });

  test("the pending list carries the same flag", async () => {
    autoModeStore.enable(AUTO_SESSION);
    const harness = await startHarness([
      ask("per_safe", AUTO_SESSION, ["ls"]),
      ask("per_delete", AUTO_SESSION, ["rm -rf build"]),
      ask("per_manual", MANUAL_SESSION, ["ls"]),
    ]);
    const response = await fetch(`${harness.base}/permission`, { headers: harness.headers });
    const items = await response.json() as Array<{ id: string; harnessAutoAnswer?: boolean }>;
    expect(Object.fromEntries(items.map((item) => [item.id, item.harnessAutoAnswer]))).toEqual({
      per_safe: true,
      per_delete: undefined,
      per_manual: undefined,
    });
  });

  test("a published server event reaches an open stream and stops after it closes", async () => {
    const harness = await startHarness();
    const stream = await openStream(harness);
    expect(serverEventSubscriberCount()).toBe(1);
    publishServerEvent({ type: "harness.test.event", properties: { value: 1 } });
    expect(await stream.next()).toEqual({ type: "harness.test.event", properties: { value: 1 } });
    await stream.close();
    const deadline = Date.now() + 5_000;
    while (serverEventSubscriberCount() > 0 && Date.now() < deadline) await Bun.sleep(10);
    expect(serverEventSubscriberCount()).toBe(0);
  });
});
