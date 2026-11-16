/** @jsxImportSource react */
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useScheduledClient } from "../scheduled/use-scheduled-client";
import { SERVICE_CONNECTIONS_QUERY_KEY, useServiceConnections } from "./service-connections-query";

export default function ConnectedServicesSettings() {
  const client = useScheduledClient();
  const queryClient = useQueryClient();
  const query = useServiceConnections(client);

  const disconnect = async (name: string) => {
    try {
      await client?.disconnectService(name);
    } catch (error) {
      toast.error(t("bbff_feature.connected_services.action_failed", { reason: error instanceof Error ? error.message : String(error) }));
    }
    await queryClient.invalidateQueries({ queryKey: SERVICE_CONNECTIONS_QUERY_KEY });
  };

  const connections = query.data ?? [];
  if (query.isSuccess && connections.length === 0) {
    return <p className="py-6 text-sm text-muted-foreground">{t("bbff_feature.connected_services.empty")}</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {connections.map((connection) => (
        <li className="flex items-center gap-3 rounded-xl border border-border/50 px-3 py-3" data-testid="connected-service-row" key={connection.name}>
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium">{connection.displayName}</p>
            <p className="break-words text-xs text-muted-foreground">{connection.hosts.join(", ")}</p>
            {connection.lastError ? <p className="text-xs text-destructive">{connection.lastError}</p> : null}
          </div>
          <Button data-testid="connected-service-disconnect" size="sm" variant="outline" onClick={() => void disconnect(connection.name)}>
            {t("bbff_feature.connected_services.disconnect")}
          </Button>
        </li>
      ))}
    </ul>
  );
}
