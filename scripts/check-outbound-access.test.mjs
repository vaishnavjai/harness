import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const checker = fileURLToPath(new URL("./check-outbound-access.mjs", import.meta.url))

test("outbound-access manifest covers every host the shipped sources use", () => {
  const result = spawnSync(process.execPath, [checker], { encoding: "utf8" })
  assert.equal(result.status, 0, `${result.stderr}${result.stdout}`)
})
