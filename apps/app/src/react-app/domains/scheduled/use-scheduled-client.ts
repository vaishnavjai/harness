import { useEffect, useState } from "react";

import { createHarnessServerClient, type HarnessServerClient } from "../../../app/lib/harness-server";
import { resolveHarnessConnection } from "../../shell/harness-connection";
import { useWorkspaceMaybe } from "../../shell/workspace-provider";

/** The local server client for the scheduled-task card and page; pages outside a workspace resolve their own. */
export function useScheduledClient(override?: HarnessServerClient | null): HarnessServerClient | null {
  const fromWorkspace = useWorkspaceMaybe()?.harnessServerClient ?? null;
  const given = override ?? fromWorkspace;
  const [resolved, setResolved] = useState<HarnessServerClient | null>(null);
  useEffect(() => {
    if (given) return;
    let live = true;
    resolveHarnessConnection()
      .then((connection) => {
        if (!live || !connection.normalizedBaseUrl || !connection.resolvedToken) return;
        setResolved(createHarnessServerClient({
          baseUrl: connection.normalizedBaseUrl,
          token: connection.resolvedToken,
          hostToken: connection.resolvedHostToken || undefined,
        }));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [given]);
  return given ?? resolved;
}
