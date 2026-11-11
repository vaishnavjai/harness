import { useEffect, useState } from "react";

import { createHarnessServerClient, type HarnessServerClient } from "../../../app/lib/harness-server";
import { resolveHarnessConnection } from "../../shell/harness-connection";
import { useWorkspaceMaybe } from "../../shell/workspace-provider";

const RETRY_MS = 2_000;

/** Resolve the local server client now; null while the server has not published a usable connection. */
export async function resolveScheduledClient(): Promise<HarnessServerClient | null> {
  const connection = await resolveHarnessConnection();
  if (!connection.normalizedBaseUrl || !connection.resolvedToken) return null;
  return createHarnessServerClient({
    baseUrl: connection.normalizedBaseUrl,
    token: connection.resolvedToken,
    hostToken: connection.resolvedHostToken || undefined,
  });
}

/** The local server client for the scheduled-task card and page; pages outside a workspace resolve their own, retrying while the server boots. */
export function useScheduledClient(override?: HarnessServerClient | null): HarnessServerClient | null {
  const fromWorkspace = useWorkspaceMaybe()?.harnessServerClient ?? null;
  const given = override ?? fromWorkspace;
  const [resolved, setResolved] = useState<HarnessServerClient | null>(null);
  useEffect(() => {
    if (given) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      resolveScheduledClient()
        .catch(() => null)
        .then((client) => {
          if (!live) return;
          if (client) setResolved(client);
          else timer = setTimeout(attempt, RETRY_MS);
        });
    };
    attempt();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [given]);
  return given ?? resolved;
}
