import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("window appearance uses black canvas and Windows/Linux title bar colors", () => {
  const source = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  assert.match(source, /titleBarOverlay:\s*\{\s*height:\s*40,\s*color:\s*"#000000",\s*symbolColor:\s*"#ffffff"\s*\}/);
  assert.match(source, /backgroundColor:\s*"#000000"/);
});
