import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

const cssPath = fileURLToPath(new URL("../src/styles/bbff-skin.css", import.meta.url));

describe("BBFF shell canvas tokens", () => {
  test("shell surfaces all resolve to the canvas token", () => {
    const css = readFileSync(cssPath, "utf8");
    for (const token of ["--sidebar", "--dls-surface", "--dls-sidebar", "--dls-canvas", "--dls-app-bg", "--dls-background", "--app-bg"]) {
      expect(css).toMatch(new RegExp(`${token}:\\s*var\\(--bbff-bg\\)`));
    }
  });
});
