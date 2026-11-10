// Helpers for the harness-shell-env engine plugin. Kept out of the plugin
// entry because OpenCode calls every function a plugin module exports.

/**
 * Credentials the engine process holds for Harness's own use. A command the
 * agent runs is a child of that process and would inherit them, and with
 * them could call the engine's or the server's APIs as if it were the app
 * (which can hand back provider keys). Shells get these emptied.
 */
export const SHELL_HIDDEN_ENV_NAMES: readonly string[] = [
  "HARNESS_SERVER_TOKEN",
  "HARNESS_HOST_TOKEN",
  "HARNESS_TOKEN",
  "HARNESS_ENGINE_SECRET",
  "HARNESS_ENCRYPTION_KEY",
  "OPENCODE_SERVER_USERNAME",
  "OPENCODE_SERVER_PASSWORD",
  "OPENCODE_PASSWORD",
];

/** The engine merges this hook's env over its own for shells and terminals, so an empty value hides the variable. */
export function hideCredentialsFromShell(output: { env?: Record<string, string> }): void {
  output.env ??= {};
  for (const name of SHELL_HIDDEN_ENV_NAMES) output.env[name] = "";
}

const SHELL_PROXY_NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "NO_PROXY", "no_proxy"] as const;

/**
 * In a product build the engine itself is sent through the egress proxy, but
 * shell commands are not (the ask before network commands is their control).
 * The server saves the person's own proxy variables in HARNESS_SHELL_PROXY_ENV;
 * shells get exactly those back and the rest empty. Without it (not a product
 * build) nothing changes.
 */
export function restoreShellProxyEnv(output: { env?: Record<string, string> }, env: NodeJS.ProcessEnv = process.env): void {
  const raw = env.HARNESS_SHELL_PROXY_ENV;
  if (raw === undefined) return;
  let saved: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed as Record<string, unknown>;
  } catch {
    // A malformed value restores nothing.
  }
  output.env ??= {};
  for (const name of SHELL_PROXY_NAMES) output.env[name] = typeof saved[name] === "string" ? saved[name] : "";
}

export function createShellEnvPlugin(env: NodeJS.ProcessEnv = process.env) {
  return async () => ({
    "shell.env": async (_input: unknown, output: { env?: Record<string, string> }) => {
      hideCredentialsFromShell(output);
      restoreShellProxyEnv(output, env);
    },
  });
}
