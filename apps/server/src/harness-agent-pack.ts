import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { harnessAgentPackPath } from "./harness-extensions-plugin-path.js";

export interface HarnessAgentPack {
  promptAddendum: string | null;
  skillsDir: string | null;
}

/** The private, git-ignored pack: extra prompt text and on-demand skills. Absent in a public clone. */
export function readHarnessAgentPack(): HarnessAgentPack {
  const dir = harnessAgentPackPath();
  const orchestrator = join(dir, "orchestrator.md");
  const skillsDir = join(dir, "skills");
  const text = existsSync(orchestrator) ? readFileSync(orchestrator, "utf8").trim() : "";
  return {
    promptAddendum: text || null,
    skillsDir: existsSync(skillsDir) ? skillsDir : null,
  };
}
