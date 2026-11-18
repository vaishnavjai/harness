import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const serverRoot = resolve(import.meta.dir, "../..");
const buildScript = (JSON.parse(readFileSync(resolve(serverRoot, "package.json"), "utf8")) as { scripts: { build: string } }).scripts.build;
const bundledEntries = buildScript.match(/src\/opencode-plugins\/[\w-]+\.ts/g) ?? [];

/** The engine's loader (Zy/$y in the opencode binary) accepts a function or an object whose `server` is a function. */
function isEnginePlugin(value: unknown): boolean {
  if (typeof value === "function") return true;
  return typeof value === "object" && value !== null && typeof (value as { server?: unknown }).server === "function";
}

describe("bundled plugin entries satisfy the engine's export contract", () => {
  test("the build script lists plugin entries", () => {
    expect(bundledEntries.length).toBeGreaterThan(0);
  });

  for (const entry of bundledEntries) {
    test(entry, async () => {
      const mod = (await import(resolve(serverRoot, entry))) as Record<string, unknown>;
      const offending = Object.entries(mod)
        .filter(([, value]) => !isEnginePlugin(value))
        .map(([name]) => name);
      expect(
        offending,
        `${entry} exports non-plugin values: ${offending.join(", ")}. The engine rejects the whole module; plugin modules may export only plugin functions, so move constants to a non-plugin module.`,
      ).toEqual([]);
    });
  }
});
