import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert, Zap } from "lucide-react";
import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import type { HarnessServerClient } from "@/app/lib/harness-server";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal";

type Props = { client: HarnessServerClient | null; sessionId: string | null };
type ReadyProps = { client: HarnessServerClient; sessionId: string };

/** Re-check while the chat is open so the server's 8-hour expiry shows up. */
const RECHECK_MS = 60_000;

const autoModeKey = (client: HarnessServerClient, sessionId: string) => ["session-auto-mode", client.baseUrl, sessionId];

function useSessionAutoMode({ client, sessionId }: ReadyProps) {
  return useQuery({
    queryKey: autoModeKey(client, sessionId),
    queryFn: () => client.getSessionAutoMode(sessionId),
    refetchInterval: RECHECK_MS,
    retry: false,
  });
}

/** Composer control for one chat's auto mode (BBFF builds only). Server state only; nothing is stored locally. */
export function SessionAutoModeControl(props: Props) {
  if (!isBbffManagedBuild() || !props.client || !props.sessionId) return null;
  // Remount per chat so a pending confirmation cannot turn on auto mode for another chat.
  return <AutoModeToggle key={`${props.client.baseUrl}:${props.sessionId}`} client={props.client} sessionId={props.sessionId} />;
}

function AutoModeToggle(props: ReadyProps) {
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const state = useSessionAutoMode(props);
  const mutation = useMutation({
    mutationFn: (enabled: boolean) => props.client.setSessionAutoMode(props.sessionId, enabled),
    onSuccess: (next) => queryClient.setQueryData(autoModeKey(props.client, props.sessionId), next),
    onError: () => toast.error(t("bbff_feature.auto_mode.error")),
    onSettled: () => void state.refetch(),
  });

  if (state.data?.enabled) {
    return (
      <span
        role="status"
        data-testid="auto-mode-badge"
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-amber-7 bg-amber-3 pl-2.5 pr-1 text-[12px] font-medium text-amber-11"
      >
        <ShieldAlert className="size-3.5" aria-hidden />
        {t("bbff_feature.auto_mode.badge")}
        <button
          type="button"
          data-testid="auto-mode-off"
          className="rounded-full bg-amber-5 px-2 py-0.5 hover:bg-amber-6 disabled:opacity-60"
          disabled={mutation.isPending}
          onClick={() => mutation.mutate(false)}
        >
          {t("bbff_feature.auto_mode.turn_off")}
        </button>
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        data-testid="auto-mode-on"
        title={t("bbff_feature.auto_mode.button_title")}
        className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-gray-10 transition-colors hover:bg-gray-3 hover:text-gray-12 disabled:opacity-50"
        disabled={!state.data || mutation.isPending}
        onClick={() => setConfirming(true)}
      >
        <Zap className="size-3.5" aria-hidden />
        {t("bbff_feature.auto_mode.button")}
      </button>
      <ConfirmModal
        open={confirming}
        variant="warning"
        title={t("bbff_feature.auto_mode.confirm_title")}
        message={t("bbff_feature.auto_mode.confirm_body")}
        confirmLabel={t("bbff_feature.auto_mode.confirm")}
        cancelLabel={t("bbff_feature.auto_mode.cancel")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          mutation.mutate(true);
        }}
      />
    </>
  );
}

/** One line under a permission card that still shows while auto mode is on. */
export function SessionAutoModePermissionHint(props: Props) {
  if (!isBbffManagedBuild() || !props.client || !props.sessionId) return null;
  return <PermissionHint client={props.client} sessionId={props.sessionId} />;
}

function PermissionHint(props: ReadyProps) {
  const state = useSessionAutoMode(props);
  if (!state.data?.enabled) return null;
  return (
    <p data-testid="auto-mode-permission-hint" className="border-b border-dls-border px-4 py-2 text-[12px] leading-5 text-amber-11">
      {t("bbff_feature.auto_mode.permission_hint")}
    </p>
  );
}
