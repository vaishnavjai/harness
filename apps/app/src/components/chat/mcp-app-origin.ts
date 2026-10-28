import type { HarnessMcpAppResource, HarnessServerClient } from "@/app/lib/harness-server";

/** The host surface owns this value. Never derive it from the selected workspace or App HTML. */
export type McpAppOrigin = {
  client: HarnessServerClient;
  workspaceId: string;
  sessionId: string | null;
  engine?: "v1" | "v2";
  readOnly: boolean;
};

export function snapshotMcpAppArguments(args?: Record<string, unknown>) {
  const snapshot = structuredClone(args);
  const seen = new WeakSet<object>();
  const freeze = (value: unknown) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  };
  freeze(snapshot);
  return snapshot;
}

export function createMcpAppActions(
  origin: McpAppOrigin,
  app: HarnessMcpAppResource,
) {
  let active = true;
  const assertActive = () => {
    if (!active) throw new Error("This App view has closed or changed. Reopen it before using its actions.");
    if (origin.readOnly) throw new Error("This view is read-only and cannot perform App actions.");
    if (!app.launchId) throw new Error("This App has no live launch context. Update BBFF Desktop and reopen the App.");
  };
  return {
    dispose: () => { active = false; },
    assertActive,
    callTool: async (name: string, args?: Record<string, unknown>, userInteraction = false) => {
      assertActive();
      const request = {
        launchId: app.launchId,
        sessionId: origin.sessionId,
        ...(origin.engine ? { engine: origin.engine } : {}),
        serverName: app.serverName,
        resourceUri: app.resourceUri,
        name,
        arguments: snapshotMcpAppArguments(args),
        // Only the isolated host proxy can attest a recent, single-use trusted
        // click. Background calls retain the server's read-only approval gate.
        // All calls still pass live-lease, same-server and permission checks.
        ...(userInteraction ? { approved: true } : {}),
      };
      try {
        const result = await origin.client.callMcpAppTool(origin.workspaceId, request);
        assertActive();
        return result;
      } catch (cause) {
        assertActive();
        // Never retry an action whose outcome may already have taken effect.
        throw cause;
      }
    },
  };
}
