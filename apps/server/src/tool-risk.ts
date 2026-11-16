export type ToolRisk = "read" | "draft" | "send" | "buy" | "delete";

export type SessionRule = {
  permission: string;
  pattern: string;
  action: "allow" | "ask" | "deny";
};

/** Reviewed list of read-only MCP tools or external tools goes here. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set<string>([
  // Scheduled-task tools: the list reads, the proposal only validates; saving needs a click on its card.
  "harness_schedule_list",
  "harness_schedule_propose",
  // Resolves candidates only; connecting is a click on the card, through a server route no tool can reach.
  "harness_connect_propose",
  // BBFF calendar reads; create, update and delete stay on the ask-by-default rule.
  "bbff-calendar_list_calendars",
  "bbff-calendar_list_events",
]);

const BUILTIN_READ_TOOLS: ReadonlySet<string> = new Set([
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
]);

const BUILTIN_DRAFT_TOOLS: ReadonlySet<string> = new Set([
  "edit",
  "write",
  "apply_patch",
  "multiedit",
  "bash",
]);

export function riskForTool(permissionKey: string): ToolRisk {
  if (READ_ONLY_TOOLS.has(permissionKey)) {
    return "read";
  }
  if (BUILTIN_READ_TOOLS.has(permissionKey)) {
    return "read";
  }
  if (BUILTIN_DRAFT_TOOLS.has(permissionKey)) {
    return "draft";
  }
  return "send";
}

export const RISKY_BASH_VERBS = [
  "curl",
  "wget",
  "Invoke-WebRequest",
  "iwr",
  "Invoke-RestMethod",
  "irm",
  "ssh",
  "scp",
  "sftp",
  "ftp",
  "nc",
  "ncat",
  "telnet",
  "gh",
  "rm",
  "rmdir",
  "del",
  "erase",
  "rd",
  "Remove-Item",
  "shred",
  "format",
  "mkfs",
  "dd",
  "git push",
  "git clean",
  "git reset --hard",
  "git branch -D",
  "npm publish",
  "pnpm publish",
  "yarn publish",
  "bun publish",
  "twine upload",
  "docker push",
  "kubectl delete",
  "sendmail",
  "mail",
] as const;

export function bashPatternsForVerb(verb: string): string[] {
  return [
    `${verb}*`,
    `* ${verb}*`,
    `*;${verb}*`,
    `*&${verb}*`,
    `*|${verb}*`,
    `*(${verb}*`,
    `*\`${verb}*`,
    `*"${verb}*`,
    `*'${verb}*`,
    `*/${verb}`,
    `*/${verb} *`,
    `*/${verb}.exe*`,
    `*\\${verb}`,
    `*\\${verb} *`,
    `*\\${verb}.exe*`,
  ];
}

/** Shell commands that fetch web pages: denied, because the built-in browser is the way to search and read the web. */
const WEB_FETCH_VERBS = ["curl", "wget", "Invoke-WebRequest", "iwr", "Invoke-RestMethod", "irm"] as const;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"] as const;

// Later rules win, so these come after the ask rules: deny every web fetch, then put loopback back to ask.
// ponytail: a command that merely contains "localhost" (or `curl evil.com; echo localhost`) also matches, and python/node/other shell tools are not covered; parse the URL host if that matters.
function webFetchBashRules(): Array<[string, "ask" | "deny"]> {
  const rules: Array<[string, "ask" | "deny"]> = [];
  for (const verb of WEB_FETCH_VERBS) {
    for (const pattern of bashPatternsForVerb(verb)) rules.push([pattern, "deny"]);
  }
  for (const verb of WEB_FETCH_VERBS) {
    for (const host of LOOPBACK_HOSTS) rules.push([`*${verb}*${host}*`, "ask"]);
  }
  return rules;
}

export function buildRiskRules(): SessionRule[] {
  const rules: SessionRule[] = [
    { permission: "*_*", pattern: "*", action: "ask" },
    { permission: "apply_patch", pattern: "*", action: "allow" },
  ];

  for (const tool of READ_ONLY_TOOLS) {
    rules.push({ permission: tool, pattern: "*", action: "allow" });
  }

  rules.push({ permission: "task", pattern: "*", action: "deny" });
  rules.push({ permission: "webfetch", pattern: "*", action: "deny" });

  for (const verb of RISKY_BASH_VERBS) {
    for (const pattern of bashPatternsForVerb(verb)) {
      rules.push({
        permission: "bash",
        pattern,
        action: "ask",
      });
    }
  }

  for (const [pattern, action] of webFetchBashRules()) rules.push({ permission: "bash", pattern, action });

  return rules;
}

export function buildRiskConfigPermissions(): Record<string, unknown> {
  const bash: Record<string, "ask" | "deny"> = {};
  for (const verb of RISKY_BASH_VERBS) {
    for (const pattern of bashPatternsForVerb(verb)) {
      bash[pattern] = "ask";
    }
  }

  // Delete first: reassigning an existing key would keep its old (earlier) position, and order decides.
  for (const [pattern, action] of webFetchBashRules()) {
    delete bash[pattern];
    bash[pattern] = action;
  }

  const result: Record<string, unknown> = {
    "*_*": "ask",
    apply_patch: "allow",
    task: "deny",
    webfetch: "deny",
  };

  for (const tool of READ_ONLY_TOOLS) {
    result[tool] = "allow";
  }

  result.bash = bash;
  return result;
}
