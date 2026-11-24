import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESS_AGENT_PROMPT } from "./harness-agent-prompt.js";
import { harnessAgentPackPath } from "./harness-extensions-plugin-path.js";
import { buildHarnessRuntimeConfigObjectFromSnapshot } from "./harness-runtime-config.js";

type AgentConfig = { prompt: string; permission: { skill: Record<string, string> } };

const roots: string[] = [];
let previousPackDir: string | undefined;

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  if (previousPackDir === undefined) delete process.env.HARNESS_AGENT_PACK_DIR;
  else process.env.HARNESS_AGENT_PACK_DIR = previousPackDir;
});

function usePack(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "harness-agent-pack-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
  }
  previousPackDir = process.env.HARNESS_AGENT_PACK_DIR;
  process.env.HARNESS_AGENT_PACK_DIR = root;
  return root;
}

function agents() {
  const config = buildHarnessRuntimeConfigObjectFromSnapshot({});
  return {
    config,
    agent: (config.agent as Record<string, AgentConfig>),
  };
}

describe("private agent pack", () => {
  test("orchestrator text is appended to the harness and scheduled prompts", () => {
    usePack({ "orchestrator.md": "\n  Pack rule A.\n\n" });
    const { agent } = agents();
    expect(agent.harness!.prompt).toBe(`${HARNESS_AGENT_PROMPT}\n\nPack rule A.`);
    expect(agent["harness-scheduled"]!.prompt).toBe(`${HARNESS_AGENT_PROMPT}\n\nPack rule A.`);
  });

  test("without a pack the prompt is unchanged and no skill path is added", () => {
    usePack({});
    const { agent, config } = agents();
    expect(agent.harness!.prompt).toBe(HARNESS_AGENT_PROMPT);
    expect(agent["harness-scheduled"]!.prompt).toBe(HARNESS_AGENT_PROMPT);
    expect(config.skills).toBeUndefined();
  });

  test("the pack skills folder is handed to the engine in place", () => {
    const root = usePack({ "skills/bbff-example/SKILL.md": "---\nname: bbff-example\ndescription: Example.\n---\nBody." });
    const { config } = agents();
    expect(config.skills).toEqual({ paths: [join(root, "skills")] });
  });

  test("pack skills are not denied for either harness agent", () => {
    usePack({ "skills/bbff-example/SKILL.md": "x" });
    const { agent } = agents();
    for (const name of ["harness", "harness-scheduled"]) {
      expect(agent[name]!.permission.skill["bbff-example"]).toBeUndefined();
      expect(Object.values(agent[name]!.permission.skill)).toEqual(Array(5).fill("deny"));
    }
  });
});

describe("harnessAgentPackPath", () => {
  test("env override, packaged resources, then the folder beside the sources", () => {
    previousPackDir = process.env.HARNESS_AGENT_PACK_DIR;
    delete process.env.HARNESS_AGENT_PACK_DIR;
    const resources = join("/opt", "Harness", "resources");
    expect(harnessAgentPackPath(join(resources, "app.asar", "server", "dist"))).toBe(join(resources, "bbff-agent-pack"));
    expect(harnessAgentPackPath(join("/repo", "apps", "server", "src"))).toBe(join("/repo", "apps", "server", "bbff-agent-pack"));
    process.env.HARNESS_AGENT_PACK_DIR = "/custom";
    expect(harnessAgentPackPath()).toBe("/custom");
  });
});
