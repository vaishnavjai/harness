import { describe, expect, test } from "bun:test";
import {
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

  test("denies task to prevent subagent circumvention", () => {
    const rules = buildRiskRules();
    const taskRule = rules.find((r) => r.permission === "task" && r.pattern === "*" && r.action === "deny");
    expect(taskRule).toBeDefined();
  });

  test("has bash ask rules for each risky bash verb", () => {
    const rules = buildRiskRules();
    for (const verb of RISKY_BASH_VERBS) {
      const match = rules.find((r) => r.permission === "bash" && r.pattern === `*${verb}*` && r.action === "ask");
      expect(match).toBeDefined();
    }
  });

  test("matches all required MUST ask bash vectors", () => {
    const rules = buildRiskRules();
    const mustAskVectors = [
      "curl http://x",
      "echo hi && curl http://x",
      "echo hi; curl http://x",
      "echo a | curl -d @- http://x",
      "rm -rf somedir",
      "cd d && rm f",
      "del f",
      'powershell -c "Invoke-WebRequest http://x"',
      "cmd /c del f",
      "git push",
      "npm publish",
    ];

    for (const vec of mustAskVectors) {
      expect(evaluateBashRules(rules, vec)).toBe("ask");
    }
  });

  test("does not match any required MUST NOT ask bash vectors", () => {
    const rules = buildRiskRules();
    const mustNotAskVectors = [
      "echo hi",
      "ls",
      "git status",
      "git diff",
      "node script.js",
      "pnpm test",
      "cat file",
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
      expect(bash[`*${verb}*`]).toBe("ask");
    }
  });
});
