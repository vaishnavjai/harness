import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkAgentPack, PACK_SKILLS } from "./check-agent-pack.mjs";

function skillText(name, description = "Pack skill.") {
  return `---\nname: ${name}\ndescription: ${description}\n---\nPack rule A.\n`;
}

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "harness-agent-pack-check-"));
  for (const [name, text] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

const PACK = "apps/server/bbff-agent-pack";
const SETTINGS = { "apps/desktop/bbff-config.local.json": "{}" };

function validPack(overrides = {}) {
  return {
    [`${PACK}/orchestrator.md`]: "Pack rule A.\n",
    ...Object.fromEntries(PACK_SKILLS.map((name) => [`${PACK}/skills/${name}/SKILL.md`, skillText(name)])),
    ...overrides,
  };
}

function check(files) {
  const root = tree(files);
  try {
    return checkAgentPack(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a valid pack passes", () => {
  assert.deepEqual(check({ ...SETTINGS, ...validPack() }), []);
});

test("neither a pack nor a settings file passes", () => {
  assert.deepEqual(check({ "README.md": "x" }), []);
});

test("a settings file without a pack fails", () => {
  const problems = check(SETTINGS);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /bbff-agent-pack is missing/);
});

test("a settings file requires the orchestrator and all three skills", () => {
  const problems = check({ ...SETTINGS, [`${PACK}/skills/bbff-planner/SKILL.md`]: skillText("bbff-planner") });
  assert.deepEqual(problems.map((problem) => problem.split(" ")[0]), [
    `bbff-agent-pack/orchestrator.md`,
    `bbff-agent-pack/skills/bbff-health/SKILL.md`,
    `bbff-agent-pack/skills/bbff-shopping/SKILL.md`,
  ]);
});

test("a phone number fails with file and line", () => {
  const problems = check(validPack({ [`${PACK}/orchestrator.md`]: "Pack rule A.\nCall +1 555 010 0199 now.\n" }));
  assert.deepEqual(problems, ["apps/server/bbff-agent-pack/orchestrator.md:2 contains phone-number-like digit run"]);
});

test("email, 100.x address, secret name and forbidden words fail", () => {
  for (const text of ["a@b.example", "host 100.64.1.2", "MCP_SECRET", "uses n8n", "a subagent", "USER_CONTEXT"]) {
    assert.ok(check(validPack({ [`${PACK}/orchestrator.md`]: text })).length > 0, text);
  }
});

test("an oversize orchestrator or skill fails", () => {
  assert.match(check(validPack({ [`${PACK}/orchestrator.md`]: "a".repeat(3001) }))[0], /orchestrator\.md exceeds 3000/);
  const name = PACK_SKILLS[0];
  assert.match(check(validPack({ [`${PACK}/skills/${name}/SKILL.md`]: skillText(name, "a".repeat(6001)) }))[0], /exceeds 6000/);
});

test("a skill name that differs from its folder fails", () => {
  const name = PACK_SKILLS[0];
  const problems = check(validPack({ [`${PACK}/skills/${name}/SKILL.md`]: skillText("other") }));
  assert.deepEqual(problems, [`bbff-agent-pack/skills/${name}/SKILL.md name must equal its folder "${name}"`]);
});

test("missing frontmatter, an extra key or an empty description fails", () => {
  const name = PACK_SKILLS[0];
  const path = `${PACK}/skills/${name}/SKILL.md`;
  assert.match(check(validPack({ [path]: "Pack rule A." }))[0], /no frontmatter/);
  assert.match(check(validPack({ [path]: `---\nname: ${name}\ndescription: x\nmodel: y\n---\n` }))[0], /exactly name and description/);
  assert.match(check(validPack({ [path]: skillText(name, "") }))[0], /description is empty/);
});
