import { expect, test } from "bun:test";

import type { HarnessServerClient } from "../src/app/lib/harness-server";
import type { Client } from "../src/app/types";
import { readManagedDisabledProviders } from "../src/react-app/domains/connections/managed-engine-config";

function serverClient(disabledProviders: string[], reads: string[]) {
  const client: Pick<HarnessServerClient, "getRuntimeDisabledProviders"> = {
    getRuntimeDisabledProviders: async (workspaceId: string) => {
      reads.push(workspaceId);
      return { ok: true, disabledProviders };
    },
  };
  // Only the one method this path calls is implemented.
  return client as HarnessServerClient;
}

test("OpenCode v1 keeps reading disabled providers from engine config", async () => {
  const reads: string[] = [];
  const v1 = {
    config: { get: async () => ({ data: { disabled_providers: ["opencode"] } }) },
  } as unknown as Client;
  expect(await readManagedDisabledProviders({
    opencodeClient: v1,
    harnessClient: serverClient(["other"], reads),
    workspaceId: "ws_1",
    workspaceType: "local",
  })).toEqual(["opencode"]);
  expect(reads).toEqual([]);
});
