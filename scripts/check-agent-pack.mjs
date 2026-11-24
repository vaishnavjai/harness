import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PACK_SKILLS = ["bbff-planner", "bbff-health", "bbff-shopping"];
const ORCHESTRATOR_MAX_BYTES = 3000;
const SKILL_MAX_BYTES = 6000;

const PERSONAL_DATA = [
  ["phone-number-like digit run", /\+?\d[\d\s().-]{7,}\d/],
  ["email address", /[\w.+-]+@[\w-]+\.[\w.-]+/],
  ["100.x.x.x address", /\b100\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/],
  ["MCP_SECRET", /MCP_SECRET/],
  ["forbidden word", /\b(?:n8n|subagent|USER_CONTEXT)\b/i],
];

function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  return Object.fromEntries(
    match[1].split(/\r?\n/).filter(Boolean).map((line) => {
      const split = line.indexOf(":");
      return split < 0 ? [line.trim(), ""] : [line.slice(0, split).trim(), line.slice(split + 1).trim()];
    }),
  );
}

function packFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? packFiles(path) : [path];
  });
}

/** Returns a list of problems; empty means the pack (or its absence) is acceptable for this tree. */
export function checkAgentPack(repoRoot) {
  const packDir = join(repoRoot, "apps", "server", "bbff-agent-pack");
  const required = existsSync(join(repoRoot, "apps", "desktop", "bbff-config.local.json"));
  if (!existsSync(packDir)) {
    return required ? ["apps/server/bbff-agent-pack is missing but apps/desktop/bbff-config.local.json is present"] : [];
  }

  const problems = [];
  const orchestrator = join(packDir, "orchestrator.md");
  if (!existsSync(orchestrator)) {
    if (required) problems.push("bbff-agent-pack/orchestrator.md is missing");
  } else if (statSync(orchestrator).size > ORCHESTRATOR_MAX_BYTES) {
    problems.push(`bbff-agent-pack/orchestrator.md exceeds ${ORCHESTRATOR_MAX_BYTES} bytes`);
  }

  for (const name of PACK_SKILLS) {
    const skill = join(packDir, "skills", name, "SKILL.md");
    const label = `bbff-agent-pack/skills/${name}/SKILL.md`;
    if (!existsSync(skill)) {
      if (required) problems.push(`${label} is missing`);
      continue;
    }
    if (statSync(skill).size > SKILL_MAX_BYTES) problems.push(`${label} exceeds ${SKILL_MAX_BYTES} bytes`);
    const meta = frontmatter(readFileSync(skill, "utf8"));
    if (!meta) problems.push(`${label} has no frontmatter`);
    else {
      if (Object.keys(meta).sort().join() !== "description,name") problems.push(`${label} frontmatter must be exactly name and description`);
      if (meta.name !== name) problems.push(`${label} name must equal its folder "${name}"`);
      if (!meta.description) problems.push(`${label} description is empty`);
    }
  }

  for (const file of packFiles(packDir)) {
    readFileSync(file, "utf8").split(/\r?\n/).forEach((line, index) => {
      for (const [label, pattern] of PERSONAL_DATA) {
        if (pattern.test(line)) problems.push(`${relative(repoRoot, file).replaceAll("\\", "/")}:${index + 1} contains ${label}`);
      }
    });
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const problems = checkAgentPack(repoRoot);
  if (problems.length) {
    process.stderr.write(`check-agent-pack failed:\n${problems.map((problem) => `  ${problem}`).join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write("check-agent-pack: ok\n");
}
