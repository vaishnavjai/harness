import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const srcDir = dirname(fileURLToPath(import.meta.url));
const typesDir = join(srcDir, "..", "..", "..", "packages", "types");

const typesImportPattern = /\b(?:import|export)\s+(type\s+)?([^;'"]*?)\s*from\s*["'](@harness\/types(?:\/[^"']+)?)["']|\bimport\s*["'](@harness\/types(?:\/[^"']+)?)["']/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

function isErasedOnCompile(typeKeyword: string | undefined, clause: string): boolean {
  if (typeKeyword) return true;
  const named = /^\{([^}]*)\}$/.exec(clause.trim());
  if (!named) return false;
  const specifiers = named[1].split(",").map((part) => part.trim()).filter(Boolean);
  return specifiers.length > 0 && specifiers.every((part) => part.startsWith("type "));
}

function runtimeTypesSubpaths(): Map<string, string[]> {
  const subpaths = new Map<string, string[]>();
  for (const file of sourceFiles(srcDir)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(typesImportPattern)) {
      const [, typeKeyword, clause, fromSpecifier, bareSpecifier] = match;
      if (fromSpecifier && isErasedOnCompile(typeKeyword, clause)) continue;
      const specifier = fromSpecifier ?? bareSpecifier;
      const subpath = specifier === "@harness/types" ? "." : `.${specifier.slice("@harness/types".length)}`;
      subpaths.set(subpath, [...(subpaths.get(subpath) ?? []), file.slice(srcDir.length + 1)]);
    }
  }
  return subpaths;
}

const packageExports = (JSON.parse(readFileSync(join(typesDir, "package.json"), "utf8")) as {
  exports: Record<string, { types: string; default: string }>;
}).exports;
const tsupConfig = readFileSync(join(typesDir, "tsup.config.ts"), "utf8");

test("the server imports at least one runtime value from @harness/types", () => {
  expect(runtimeTypesSubpaths().size).toBeGreaterThan(0);
});

for (const [subpath, importers] of runtimeTypesSubpaths()) {
  test(`@harness/types ${subpath} resolves to built JavaScript under plain Node (imported by ${importers[0]})`, () => {
    const target = packageExports[subpath]?.default;
    expect(target).toMatch(/^\.\/dist\/.+\.js$/);
    const entry = target.slice("./dist/".length, -".js".length);
    const source = packageExports[subpath].types.replace("./", "");
    expect(tsupConfig).toMatch(new RegExp(String.raw`["']?${entry}["']?:[ ]*"${source}"`));
  });
}
