import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Hand, LoaderCircle, ShieldAlert, ShieldCheck } from "lucide-react";
import type { HarnessServerClient, WorkspaceRunModeResponse } from "@/app/lib/harness-server";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { toast } from "@/components/ui/sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useDesktopRestriction } from "@/react-app/domains/cloud/desktop-config-provider";
import { useFeatureFlagsPreferences } from "@/react-app/domains/settings/state/feature-flags-preferences";

type Props = { client: HarnessServerClient | null; workspaceId: string | null; busy: boolean };

export const runModes = [
  { value: "approve", label: "Ask before actions", description: "Pause for tool approval unless a workspace rule allows it.", icon: Hand },
  { value: "default", label: "Workspace defaults", description: "Use your existing setup to decide when to ask.", icon: ShieldCheck },
] as const;

export function WorkspaceRunModeMenu(props: Props) {
  const { workspaceRunModeEnabled } = useFeatureFlagsPreferences();
  const restricted = useDesktopRestriction("allowControlSettings");
  if (!workspaceRunModeEnabled || restricted || !isDesktopRuntime() || !props.client || !props.workspaceId) return null;
  // Remount on endpoint/workspace changes so a pending confirmation cannot
  // apply the previous pane's choice to a newly selected workspace.
  return <WorkspaceRunModePicker key={`${props.client.baseUrl}:${props.workspaceId}`} client={props.client} workspaceId={props.workspaceId} busy={props.busy} />;
}

export function WorkspaceRunModeContent({
  mode,
  locked,
  onSelect,
}: {
  mode: WorkspaceRunModeResponse | undefined;
  locked: boolean;
  onSelect: (value: "default" | "approve") => void;
}) {
  const isRunEverything = mode?.mode === "run-everything";
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel className="px-3 text-sm">How should BBFF Desktop handle approvals?</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={mode?.mode ?? ""}>
          {runModes.map((item) => (
            <DropdownMenuRadioItem
              key={item.value}
              value={item.value}
              onClick={() => onSelect(item.value)}
              aria-label={item.label}
              data-testid={`run-mode-${item.value}`}
              disabled={locked}
              className="gap-3 py-3"
            >
              <item.icon className="size-5" />
              <span className="min-w-0">
                <span className="block">{item.label}</span>
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{item.description}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {isRunEverything ? (
          <div
            role="status"
            data-testid="run-mode-run-everything-disabled"
            className="flex items-start gap-3 px-3 py-3 text-orange-600 dark:text-orange-400"
          >
            <ShieldAlert className="size-5 shrink-0" />
            <span className="min-w-0">
              <span className="block font-medium">Run everything (not available in this build)</span>
              <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                This workspace is in run-everything mode, which is not available in this build. Select a supported mode above.
              </span>
            </span>
          </div>
        ) : null}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <p className="px-3 py-2 text-xs text-muted-foreground">Applies to every chat in this workspace. Specific workspace rules still apply.</p>
      {mode?.reason ? <p role="status" className="px-3 pb-2 text-xs text-muted-foreground">{mode.reason}</p> : null}
      {mode?.refreshPending ? <p role="status" className="px-3 pb-2 text-xs text-orange-600">Saved, but engine refresh is pending. Select the mode again to retry.</p> : null}
    </>
  );
}

export function WorkspaceRunModePicker({
  client,
  workspaceId,
  busy,
}: {
  client: HarnessServerClient;
  workspaceId: string;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const queryKey = ["workspace-run-mode", client.baseUrl, workspaceId];
  const mode = useQuery({ queryKey, queryFn: () => client.getWorkspaceRunMode(workspaceId), retry: false });
  const mutation = useMutation({
    mutationKey: queryKey,
    mutationFn: (value: "default" | "approve") => client.setWorkspaceRunMode(workspaceId, value),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      setOpen(false);
      if (result.refreshPending) toast.warning(result.reason ?? "Saved. Reload this workspace before relying on the new mode.");
      else toast.success("Workspace run mode updated.");
    },
    onError: (error: Error) => {
      toast.error(error.message);
      void mode.refetch();
    },
  });
  const isRunEverything = mode.data?.mode === "run-everything";
  const selected = runModes.find((item) => item.value === mode.data?.mode);
  const label = mode.isError
    ? "Unavailable"
    : isRunEverything
      ? "Run everything (not available in this build)"
      : selected?.label ?? (mode.isPending ? "Loading" : "Custom rules");
  const Icon = mode.data?.supported === false || mode.isError || mode.data?.refreshPending || isRunEverything
    ? ShieldAlert
    : selected?.icon ?? ShieldCheck;
  const locked = busy || mutation.isPending || mode.isFetching || !mode.data?.supported;
  const select = (value: unknown) => {
    if (locked || (value !== "default" && value !== "approve")) return;
    mutation.mutate(value);
  };
  return (
    <DropdownMenu open={open} onOpenChange={(next) => { setOpen(next); if (next) void mode.refetch(); }}>
      <DropdownMenuTrigger
        data-testid="workspace-run-mode-trigger"
        aria-label={`Workspace run mode: ${label}${mode.data?.refreshPending ? " (refresh pending)" : ""}`}
        title={`Workspace run mode: ${label}${mode.data?.refreshPending ? " — refresh pending" : ""}`}
        className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-gray-3 ${isRunEverything || mode.data?.refreshPending ? "text-orange-600 dark:text-orange-400" : "text-gray-10"}`}
      >
        {mutation.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Icon className="size-4" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" sideOffset={10} className="w-[min(390px,calc(100vw-32px))] p-2">
        <WorkspaceRunModeContent mode={mode.data} locked={locked} onSelect={select} />
        {busy ? <p role="status" className="px-3 pb-2 text-xs text-muted-foreground">Wait for this workspace to finish before changing its mode.</p> : null}
        {mode.isError ? <p role="alert" className="px-3 pb-2 text-xs text-destructive">Run modes are unavailable. {mode.error.message}</p> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
