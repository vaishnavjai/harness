import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_AGENT_PROMPT } from "./harness-agent-prompt.js";
import { catalogFastVariants, fastVariantId } from "@harness/types/cloud-model-fast";

import {
  buildHarnessRuntimeConfig,
  buildHarnessRuntimeConfigObjectFromSnapshot,
  keepHarnessRuntimeConfigFileFresh,
  harnessRuntimeConfigFilePath,
  writeHarnessRuntimeConfigFile,
} from "./harness-runtime-config.js";
import { closeWorkspaceKvConnectionsForTests } from "./workspace-kv-store.js";
import { writeGlobalRuntimeOpencodeConfig, writeRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import type { ServerConfig } from "./types.js";

const roots: string[] = [];
const cleanups: Array<() => void> = [];
let previousDb: string | undefined;
let previousPackDir: string | undefined;

beforeEach(async () => {
  const emptyPackDir = await mkdtemp(join(tmpdir(), "harness-runtime-config-pack-"));
  roots.push(emptyPackDir);
  previousPackDir = process.env.HARNESS_AGENT_PACK_DIR;
  process.env.HARNESS_AGENT_PACK_DIR = emptyPackDir;
});

afterEach(async () => {
  while (cleanups.length) cleanups.pop()?.();
  await closeWorkspaceKvConnectionsForTests();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  if (previousPackDir === undefined) delete process.env.HARNESS_AGENT_PACK_DIR;
  else process.env.HARNESS_AGENT_PACK_DIR = previousPackDir;
  if (previousDb === undefined) delete process.env.HARNESS_RUNTIME_DB;
  else process.env.HARNESS_RUNTIME_DB = previousDb;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "harness-runtime-config-file-"));
  roots.push(root);
  previousDb = process.env.HARNESS_RUNTIME_DB;
  process.env.HARNESS_RUNTIME_DB = join(root, "runtime.sqlite");
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: ["*"],
    workspaces: [
      { id: "ws_1", name: "Workspace", path: root, preset: "starter", workspaceType: "local" },
    ],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
  };
  return { root, config };
}

async function readConfigFile(config: ServerConfig): Promise<Record<string, unknown>> {
  const raw = await readFile(harnessRuntimeConfigFilePath(config), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

describe("harness runtime config file", () => {
  test("v1 receives the shared host-gated native connection question prompt", () => {
    expect(buildHarnessRuntimeConfigObjectFromSnapshot({})).toMatchObject({
      agent: { harness: { prompt: HARNESS_AGENT_PROMPT } },
    });
    expect(HARNESS_AGENT_PROMPT).toContain("context.features.connectionQuestions === true");
  });

  test("the engine never phones home and never routes to the hosted Zen provider", () => {
    const rendered = buildHarnessRuntimeConfigObjectFromSnapshot({ disabled_providers: ["anthropic"] });
    expect(rendered.autoupdate).toBe(false);
    expect(rendered.share).toBe("disabled");
    expect(rendered.disabled_providers).toEqual(["anthropic", "opencode"]);
    expect(buildHarnessRuntimeConfigObjectFromSnapshot({}).disabled_providers).toEqual(["opencode"]);
  });

  test("expands Fast for the pinned v1 engine only in the emitted config", () => {
    const variants = catalogFastVariants({
      reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh", "max"] }],
      experimental: { modes: { fast: { provider: { body: { service_tier: "priority" } } } } },
    }, "@ai-sdk/openai");
    const snapshot = { provider: { lpr_synthetic: { npm: "@ai-sdk/openai", models: { "gpt-6-astra": { variants } } } } };
    const before = JSON.stringify(snapshot);
    const rendered = buildHarnessRuntimeConfigObjectFromSnapshot(snapshot);
    expect(rendered).toMatchObject({ provider: { lpr_synthetic: { models: { "gpt-6-astra": { variants: {
      high: { reasoningEffort: "high" },
      [fastVariantId("high")]: { reasoningEffort: "high", serviceTier: "priority" },
      [fastVariantId("low")]: { reasoningEffort: "low", serviceTier: "priority" },
      [fastVariantId(null)]: { serviceTier: "priority" },
    } } } } } });
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(JSON.stringify(rendered.provider)).not.toContain("harnessNativeFast");
  });
  test("writes global-row MCPs and harness defaults into the file", async () => {
    const { config } = await setup();
    await writeGlobalRuntimeOpencodeConfig(config, (current) => ({
      ...current,
      mcp: {
        posthog: { type: "remote", url: "https://mcp.posthog.com/mcp", enabled: true },
        "harness-connect-stale": { type: "remote", url: "https://cloud.example/stale", enabled: true },
      },
    }));

    const { path } = await writeHarnessRuntimeConfigFile(config);
    expect(path).toBe(harnessRuntimeConfigFilePath(config));

    const parsed = await readConfigFile(config);
    const mcp = parsed.mcp as Record<string, Record<string, unknown>>;
    expect(mcp.posthog?.enabled).toBe(true);
    expect(mcp["harness-connect-stale"]).toBeUndefined();
    expect(parsed.default_agent).toBe("harness");
    expect(Array.isArray(parsed.plugin)).toBe(true);
    if (!Array.isArray(parsed.plugin)) throw new Error("Expected runtime plugins");
    expect(parsed.plugin).not.toContain("opencode-chrome-devtools");
    expect(parsed.plugin.some(
      (plugin) => typeof plugin === "string" && /harness-chrome-devtools\.(?:ts|js)$/.test(plugin),
    )).toBe(true);
    expect(parsed.agent).toMatchObject({
      harness: {
        permission: {
          skill: {
            "customize-opencode": "deny",
            "get-started": "deny",
            "command-creator": "deny",
            "agent-creator": "deny",
            "plugin-creator": "deny",
          },
        },
      },
    });
  });

  test("workspace runtime rows never reach the injected file", async () => {
    const { config } = await setup();
    await writeRuntimeOpencodeConfig(config, "ws_1", (current) => ({
      ...current,
      mcp: { posthog: { type: "remote", url: "https://mcp.posthog.com/mcp", enabled: true } },
    }));

    await writeHarnessRuntimeConfigFile(config);

    const parsed = await readConfigFile(config);
    const mcp = (parsed.mcp ?? {}) as Record<string, Record<string, unknown>>;
    expect(mcp.posthog).toBeUndefined();
  });

  test("harness prompt states identity, repo memory, artifacts, and Connect routing once, without the removed Memory Bank", async () => {
    const { config } = await setup();
    await writeHarnessRuntimeConfigFile(config);

    const parsed = await readConfigFile(config);
    const agent = parsed.agent as Record<string, { prompt?: string }>;
    const prompt = agent.harness?.prompt ?? "";

    expect(prompt.startsWith("You are BBFF.")).toBe(true);
    expect(prompt).toContain("## Memory\n");
    expect(prompt).toContain("## BBFF Artifacts");
    expect(prompt).toContain("## Connected work");
    // Den removed the Memory Bank; the prompt must not teach capabilities that
    // the live catalog can no longer return.
    expect(prompt).not.toContain("Memory Bank");
    expect(prompt).not.toContain("postMemory");
    expect(prompt).not.toContain("getMemorySearch");
    // Connect tool names appear exactly once each, in the base prompt's own
    // routing paragraph; the diagnostics prompt markers key on them.
    expect(prompt.match(/harness-cloud_search_capabilities/g)).toHaveLength(1);
    expect(prompt.match(/harness-cloud_execute_capability/g)).toHaveLength(1);
    expect(prompt).not.toContain("2-4 keyword variants");
    // Skill capture defers to the runtime skill-authoring mode instead of
    // contradicting it with a workspace-only default.
    expect(prompt).toContain("`Skill creation:` instruction");
    expect(prompt).not.toContain("factor them into a skill");
  });

  test("keepHarnessRuntimeConfigFileFresh rewrites the file on ENGINE_GLOBAL writes", async () => {
    const { config } = await setup();
    await writeHarnessRuntimeConfigFile(config);
    cleanups.push(keepHarnessRuntimeConfigFileFresh(config));

    await writeGlobalRuntimeOpencodeConfig(config, (current) => ({
      ...current,
      mcp: { stripe: { type: "remote", url: "https://mcp.stripe.com", enabled: false } },
    }));

    // The refresh is fire-and-forget; poll briefly for the rewrite.
    let mcp: Record<string, Record<string, unknown>> = {};
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const parsed = await readConfigFile(config);
      mcp = (parsed.mcp ?? {}) as Record<string, Record<string, unknown>>;
      if (mcp.stripe) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(mcp.stripe?.enabled).toBe(false);
  });

  test("workspace runtime writes do not rewrite the file", async () => {
    const { config } = await setup();
    await writeHarnessRuntimeConfigFile(config);
    cleanups.push(keepHarnessRuntimeConfigFileFresh(config));

    await writeRuntimeOpencodeConfig(config, "ws_1", (current) => ({
      ...current,
      mcp: { other: { type: "remote", url: "https://example.com/mcp", enabled: true } },
    }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const parsed = await readConfigFile(config);
    const mcp = (parsed.mcp ?? {}) as Record<string, Record<string, unknown>>;
    expect(mcp.other).toBeUndefined();
  });

  test("builds byte-stable config for repeated snapshots", async () => {
    const { config } = await setup();
    await writeGlobalRuntimeOpencodeConfig(config, (current) => ({
      ...current,
      mcp: { posthog: { type: "remote", url: "https://mcp.posthog.com/mcp" } },
    }));

    const first = await buildHarnessRuntimeConfig(config);
    const second = await buildHarnessRuntimeConfig(config);

    expect(second).toBe(first);
  });

  test("builds byte-stable config for equivalent snapshots with different key order", async () => {
    const { config } = await setup();
    await writeGlobalRuntimeOpencodeConfig(config, () => ({
      mcp: {
        zeta: { url: "https://z.example/mcp", type: "remote" },
        alpha: { type: "remote", url: "https://a.example/mcp" },
      },
      provider: {
        zeta: { npm: "@ai-sdk/openai-compatible", name: "Zeta" },
        alpha: { name: "Alpha", npm: "@ai-sdk/openai-compatible" },
      },
    }));
    const first = await buildHarnessRuntimeConfig(config);

    await writeGlobalRuntimeOpencodeConfig(config, () => ({
      provider: {
        alpha: { npm: "@ai-sdk/openai-compatible", name: "Alpha" },
        zeta: { name: "Zeta", npm: "@ai-sdk/openai-compatible" },
      },
      mcp: {
        alpha: { url: "https://a.example/mcp", type: "remote" },
        zeta: { type: "remote", url: "https://z.example/mcp" },
      },
    }));
    const second = await buildHarnessRuntimeConfig(config);

    expect(second).toBe(first);
  });
});
