import { useQuery } from "@tanstack/react-query";

import type { HarnessServerClient } from "@/app/lib/harness-server";

export const SERVICE_CONNECTIONS_QUERY_KEY = ["service-connections"] as const;

/** The connected services. Kept fresh by the `harness.service_connections.changed` server event (session-sync.ts), never by polling. */
export function useServiceConnections(client: HarnessServerClient | null) {
  return useQuery({
    queryKey: SERVICE_CONNECTIONS_QUERY_KEY,
    queryFn: async ({ signal }) => (await client!.listServiceConnections(signal)).connections,
    enabled: client !== null,
  });
}
