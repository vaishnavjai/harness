import { describe, expect, test } from "bun:test";

import * as entry from "./harness-shell-env.js";
import { SHELL_HIDDEN_ENV_NAMES, createShellEnvPlugin, hideCredentialsFromShell } from "./harness-shell-env-core.js";

describe("harness-shell-env plugin", () => {
  test("exports only the default plugin function", () => {
    expect(Object.keys(entry)).toEqual(["default"]);
  });

  test("empties every Harness credential and keeps what the hook was given", async () => {
    const hooks = await createShellEnvPlugin()();
    const output = { env: { KEEP_ME: "1" } as Record<string, string> };
    await hooks["shell.env"]({ cwd: "/work" }, output);
    for (const name of SHELL_HIDDEN_ENV_NAMES) expect(output.env[name]).toBe("");
    expect(output.env.KEEP_ME).toBe("1");
  });

  test("works when the engine passes no env object", () => {
    const output: { env?: Record<string, string> } = {};
    hideCredentialsFromShell(output);
    expect(output.env?.OPENCODE_SERVER_PASSWORD).toBe("");
  });

  test("covers the credentials the engine actually holds", () => {
    for (const name of ["HARNESS_SERVER_TOKEN", "OPENCODE_SERVER_PASSWORD", "HARNESS_ENGINE_SECRET", "OPENCODE_PASSWORD"]) {
      expect(SHELL_HIDDEN_ENV_NAMES).toContain(name);
    }
  });
});

describe("shell proxy variables in product mode", () => {
  const NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "NO_PROXY", "no_proxy"];

  test("restores the person's own proxy variables and blanks the rest, so shells do not use the engine's proxy", async () => {
    const hooks = await createShellEnvPlugin({ HARNESS_SHELL_PROXY_ENV: JSON.stringify({ HTTPS_PROXY: "http://corp:3128" }) })();
    const output = { env: { HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1", KEEP_ME: "1" } as Record<string, string> };
    await hooks["shell.env"]({ cwd: "/work" }, output);
    expect(output.env.HTTPS_PROXY).toBe("http://corp:3128");
    for (const name of NAMES.filter((name) => name !== "HTTPS_PROXY")) expect(output.env[name]).toBe("");
    expect(output.env.KEEP_ME).toBe("1");
  });

  test("an empty saved set blanks all six", async () => {
    const hooks = await createShellEnvPlugin({ HARNESS_SHELL_PROXY_ENV: "{}" })();
    const output = { env: {} as Record<string, string> };
    await hooks["shell.env"]({ cwd: "/work" }, output);
    for (const name of NAMES) expect(output.env[name]).toBe("");
  });

  test("without the saved set (not a product build) proxy variables are left alone", async () => {
    const hooks = await createShellEnvPlugin({})();
    const output = { env: { HTTPS_PROXY: "http://corp:3128" } as Record<string, string> };
    await hooks["shell.env"]({ cwd: "/work" }, output);
    expect(output.env.HTTPS_PROXY).toBe("http://corp:3128");
    expect(Object.keys(output.env)).not.toContain("NO_PROXY");
  });

  test("ignores a malformed saved set", async () => {
    const hooks = await createShellEnvPlugin({ HARNESS_SHELL_PROXY_ENV: "not json" })();
    const output = { env: {} as Record<string, string> };
    await hooks["shell.env"]({ cwd: "/work" }, output);
    for (const name of NAMES) expect(output.env[name]).toBe("");
  });
});
