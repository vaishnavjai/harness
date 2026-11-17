import { expect, test } from "bun:test";

import { HARNESS_AGENT_PROMPT } from "../harness-agent-prompt.js";
import { HarnessCapabilitiesKnowledge } from "./harness-capabilities-knowledge.js";
import { HarnessExtensionsPreview } from "./harness-extensions-preview.js";
import { HarnessPdfAttachments } from "./harness-pdf-attachments.js";
import { HarnessSpreadsheets } from "./harness-spreadsheets.js";

type ToolMap = Record<string, { description: string }>;
type SystemTransform = (input: unknown, output: { system: string[] }) => Promise<void>;
type BundledPlugin = { tool?: unknown; "experimental.chat.system.transform"?: unknown };

async function bundledPlugins(): Promise<BundledPlugin[]> {
  return Promise.all([HarnessCapabilitiesKnowledge(), HarnessExtensionsPreview(), HarnessSpreadsheets(), HarnessPdfAttachments()]);
}

async function connectSection(): Promise<string> {
  const knowledge = await HarnessCapabilitiesKnowledge();
  const output = { system: [] as string[] };
  await knowledge["experimental.chat.system.transform"]({}, output);
  const text = output.system.join("\n");
  const start = text.indexOf("## Connect and MCP servers");
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end === -1 ? undefined : end);
}

test("every harness tool named in model-facing text is registered by a bundled plugin", async () => {
  const plugins = await bundledPlugins();
  const registered = plugins.flatMap((plugin) => Object.entries((plugin.tool ?? {}) as ToolMap));
  const registeredNames = new Set(registered.map(([name]) => name));

  const output = { system: [HARNESS_AGENT_PROMPT] };
  for (const plugin of plugins) {
    const transform = plugin["experimental.chat.system.transform"] as SystemTransform | undefined;
    await transform?.({}, output);
  }
  const modelFacing = [...output.system, ...registered.map(([, tool]) => tool.description)].join("\n");

  const named = new Set(modelFacing.match(/\bharness_[a-z][a-z_]*[a-z]\b/g) ?? []);
  const unregistered = [...named].filter((name) => !registeredNames.has(name));
  expect(unregistered).toEqual([]);
  expect(registeredNames.has("harness_connect_propose")).toBe(true);
});

test("the Connect section routes to harness_connect_propose and never to Settings", async () => {
  const section = await connectSection();
  expect(section).toContain("call harness_connect_propose");
  expect(section).not.toContain("Settings >");
});
