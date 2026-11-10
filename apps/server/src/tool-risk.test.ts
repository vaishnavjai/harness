import { describe, expect, test } from "bun:test";
import {
  bashPatternsForVerb,
  buildRiskConfigPermissions,
  buildRiskRules,
  READ_ONLY_TOOLS,
  riskForTool,
  RISKY_BASH_VERBS,
  type SessionRule,
} from "./tool-risk.js";

function globMatches(pattern: string, text: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`).test(text);
}

function evaluateBashRules(rules: SessionRule[], command: string): "allow" | "ask" | "deny" | null {
  for (let i = rules.length - 1; i >= 0; i--) {
    const r = rules[i]!;
    if (r.permission === "bash" && globMatches(r.pattern, command)) {
      return r.action;
    }
  }
  return null;
}

describe("riskForTool", () => {
  test("classifies built-in read tools as read", () => {
    const readTools = [
      "read",
      "glob",
      "grep",
      "list",
      "todowrite",
      "question",
      "skill",
      "webfetch",
      "websearch",
      "codesearch",
      "task",
    ];
    for (const tool of readTools) {
      expect(riskForTool(tool)).toBe("read");
    }
  });

  test("classifies built-in draft tools and bash as draft", () => {
    const draftTools = ["edit", "write", "apply_patch", "multiedit", "bash"];
    for (const tool of draftTools) {
      expect(riskForTool(tool)).toBe("draft");
    }
  });

  test("fails closed to send for MCP keys and unknown keys", () => {
    expect(riskForTool("notes_send_note")).toBe("send");
    expect(riskForTool("notes_ping")).toBe("send");
    expect(riskForTool("github_create_issue")).toBe("send");
    expect(riskForTool("totally_unknown_custom_tool")).toBe("send");
  });

  test("treats keys in READ_ONLY_TOOLS as read", () => {
    (READ_ONLY_TOOLS as Set<string>).add("custom_read_tool");
    try {
      expect(riskForTool("custom_read_tool")).toBe("read");
    } finally {
      (READ_ONLY_TOOLS as Set<string>).delete("custom_read_tool");
    }
  });
});

describe("buildRiskRules", () => {
  test("places *_* ask before exceptions", () => {
    const rules = buildRiskRules();
    const starIdx = rules.findIndex((r) => r.permission === "*_*" && r.action === "ask");
    const patchIdx = rules.findIndex((r) => r.permission === "apply_patch" && r.action === "allow");

    expect(starIdx).toBeGreaterThanOrEqual(0);
    expect(patchIdx).toBeGreaterThan(starIdx);
  });

  test("includes exceptions for read-only tools if present", () => {
    (READ_ONLY_TOOLS as Set<string>).add("notes_ping");
    try {
      const rules = buildRiskRules();
      const pingIdx = rules.findIndex((r) => r.permission === "notes_ping" && r.action === "allow");
      const starIdx = rules.findIndex((r) => r.permission === "*_*" && r.action === "ask");
      expect(pingIdx).toBeGreaterThan(starIdx);
    } finally {
      (READ_ONLY_TOOLS as Set<string>).delete("notes_ping");
    }
  });

  test("allows the schedule tools without a prompt, after the *_* ask", () => {
    const rules = buildRiskRules();
    const starIdx = rules.findIndex((r) => r.permission === "*_*" && r.action === "ask");
    for (const tool of ["harness_schedule_list", "harness_schedule_propose"]) {
      expect(READ_ONLY_TOOLS.has(tool)).toBe(true);
      expect(riskForTool(tool)).toBe("read");
      expect(rules.findIndex((r) => r.permission === tool && r.action === "allow")).toBeGreaterThan(starIdx);
      expect(buildRiskConfigPermissions()[tool]).toBe("allow");
    }
  });

  test("denies task to prevent subagent circumvention", () => {
    const rules = buildRiskRules();
    const taskRule = rules.find((r) => r.permission === "task" && r.pattern === "*" && r.action === "deny");
    expect(taskRule).toBeDefined();
  });

  test("has bash ask rules for each risky bash verb", () => {
    const rules = buildRiskRules();
    for (const verb of RISKY_BASH_VERBS) {
      for (const pattern of bashPatternsForVerb(verb)) {
        const match = rules.find((r) => r.permission === "bash" && r.pattern === pattern && r.action === "ask");
        expect(match).toBeDefined();
      }
    }
  });

  test("buildRiskRules and buildRiskConfigPermissions list exactly the same bash patterns", () => {
    const rules = buildRiskRules();
    const config = buildRiskConfigPermissions();
    const rulePatterns = rules.filter((r) => r.permission === "bash").map((r) => r.pattern);
    const configBash = config.bash as Record<string, string>;
    const configPatterns = Object.keys(configBash);

    expect(new Set(rulePatterns)).toEqual(new Set(configPatterns));
    expect(rulePatterns.length).toBe(configPatterns.length);
  });

  test("matches all required MUST ask bash vectors", () => {
    const rules = buildRiskRules();
    const mustAskVectors = [
      "curl http://x",
      "echo hi && curl http://x",
      "echo hi;curl http://x",
      "echo a|curl -d @- http://x",
      "(curl http://x)",
      "echo $(curl http://x)",
      "echo `curl http://x`",
      "/usr/bin/curl http://x",
      "C:\\Windows\\System32\\curl.exe http://x",
      'powershell -c "Invoke-WebRequest http://x"',
      "rm -rf somedir",
      "cd d && rm f",
      "sudo rm f",
      "xargs rm",
      "timeout 5 curl http://x",
      "env X=1 curl http://x",
      "del f",
      "cmd /c del f",
      "Remove-Item f",
      "git push",
      "git push origin main",
      "npm publish",
      "npm publish --tag x",
      "git reset --hard HEAD~1",
      "git branch -D x",
      "docker push img",
      "kubectl delete pod x",
      "dd if=/dev/zero of=x",
      "sendmail a@b",
      "mail -s s a@b",
      "gh pr create",
      "ssh host",
      "scp a b:c",
      "nc host 80",
      "format C:",
      "shred f",
      "wget http://x",
      "iwr http://x",
      "irm http://x",
    ];

    for (const vec of mustAskVectors) {
      expect(evaluateBashRules(rules, vec)).toBe("ask");
    }
  });

  test("does not match any required MUST NOT ask bash vectors", () => {
    const rules = buildRiskRules();
    const mustNotAskVectors = [
      "git add -A",
      "git add .",
      "git status",
      "git diff",
      "git log --oneline",
      'git commit -m "update the model"',
      "grep -rn record src",
      "sed -i s/a/b/ f",
      "pnpm install",
      "pnpm run build",
      "bun test",
      "node script.js",
      "npx tsc --noEmit",
      "python main.py",
      "ls -la",
      "ls adding",
      "cat package.json",
      "cat README.md",
      "cat src/format.ts",
      "cat src\\format.ts",
      "cat words.txt",
      "echo hello",
      'echo "keyboard"',
      "mkdir -p out",
      "cp a b",
      "mv a b",
      "head -n 20 file",
      "grep model src",
    ];

    for (const vec of mustNotAskVectors) {
      expect(evaluateBashRules(rules, vec)).toBeNull();
    }
  });
});

describe("buildRiskConfigPermissions", () => {
  test("renders config object form with ask rules and task deny", () => {
    const config = buildRiskConfigPermissions();
    expect(config["*_*"]).toBe("ask");
    expect(config.apply_patch).toBe("allow");
    expect(config.task).toBe("deny");
    expect(typeof config.bash).toBe("object");
    const bash = config.bash as Record<string, string>;
    for (const verb of RISKY_BASH_VERBS) {
      for (const pattern of bashPatternsForVerb(verb)) {
        expect(bash[pattern]).toBe("ask");
      }
    }
  });
});
