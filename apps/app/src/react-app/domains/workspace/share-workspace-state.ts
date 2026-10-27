import type { ShareField } from "./types";
/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useReducer } from "react";

import {
  buildHarnessWorkspaceBaseUrl,
  createHarnessServerClient,
} from "../../../app/lib/harness-server";
import type {
  EngineInfo,
  HarnessServerInfo,
  WorkspaceInfo,
} from "../../../app/lib/desktop";
import type { HarnessServerSettings } from "../../../app/lib/harness-server";
import { t } from "../../../i18n";
import { isDesktopRuntime, normalizeDirectoryPath } from "../../../app/utils";

export type ShareWorkspaceState = ReturnType<typeof useShareWorkspaceState>;

type UseShareWorkspaceStateOptions = {
  workspaces: WorkspaceInfo[];
  harnessServerHostInfo: HarnessServerInfo | null;
  harnessServerSettings: HarnessServerSettings;
  engineInfo: EngineInfo | null;
  exportWorkspaceBusy: boolean;
  openLink: (url: string) => void;
  workspaceLabel: (workspace: WorkspaceInfo) => string;
};

type ShareWorkspaceLocalState = {
  shareWorkspaceId: string | null;
  shareLocalHarnessWorkspaceId: string | null;
};

type ShareWorkspaceLocalAction =
  | { type: "open"; workspaceId: string }
  | { type: "close" }
  | { type: "localHarnessWorkspace"; workspaceId: string | null };

const initialShareWorkspaceLocalState: ShareWorkspaceLocalState = {
  shareWorkspaceId: null,
  shareLocalHarnessWorkspaceId: null,
};

function shareWorkspaceLocalReducer(
  state: ShareWorkspaceLocalState,
  action: ShareWorkspaceLocalAction,
): ShareWorkspaceLocalState {
  switch (action.type) {
    case "open":
      return { ...state, shareWorkspaceId: action.workspaceId };
    case "close":
      return { ...state, shareWorkspaceId: null };
    case "localHarnessWorkspace":
      return { ...state, shareLocalHarnessWorkspaceId: action.workspaceId };
  }
}

export function useShareWorkspaceState(options: UseShareWorkspaceStateOptions) {
  const [{ shareWorkspaceId, shareLocalHarnessWorkspaceId }, dispatchShareWorkspace] = useReducer(
    shareWorkspaceLocalReducer,
    initialShareWorkspaceLocalState,
  );

  const openShareWorkspace = useCallback((workspaceId: string) => {
    dispatchShareWorkspace({ type: "open", workspaceId });
  }, []);

  const closeShareWorkspace = useCallback(() => {
    dispatchShareWorkspace({ type: "close" });
  }, []);

  const shareWorkspace = useMemo(() => {
    const id = shareWorkspaceId;
    if (!id) return null;
    return options.workspaces.find((workspace) => workspace.id === id) ?? null;
  }, [options.workspaces, shareWorkspaceId]);

  const shareWorkspaceName = useMemo(() => {
    return shareWorkspace ? options.workspaceLabel(shareWorkspace) : "";
  }, [options, shareWorkspace]);

  const shareWorkspaceDetail = useMemo(() => {
    const workspace = shareWorkspace;
    if (!workspace) return "";
    return workspace.path?.trim() || "";
  }, [shareWorkspace]);

  useEffect(() => {
    void shareWorkspaceId;
  }, [shareWorkspaceId]);

  useEffect(() => {
    const workspace = shareWorkspace;
    const baseUrl = options.harnessServerHostInfo?.baseUrl?.trim() ?? "";
    const token =
      options.harnessServerHostInfo?.ownerToken?.trim() ||
      options.harnessServerHostInfo?.clientToken?.trim() ||
      "";
    const workspacePath = workspace?.workspaceType === "local" ? (workspace.path?.trim() ?? "") : "";

    if (
      !workspace ||
      workspace.workspaceType !== "local" ||
      !workspacePath ||
      !baseUrl ||
      !token
    ) {
      dispatchShareWorkspace({ type: "localHarnessWorkspace", workspaceId: null });
      return;
    }

    let cancelled = false;
    dispatchShareWorkspace({ type: "localHarnessWorkspace", workspaceId: null });

    void (async () => {
      try {
        const client = createHarnessServerClient({ baseUrl, token });
        const response = await client.listWorkspaces();
        if (cancelled) return;
        const items = Array.isArray(response.items) ? response.items : [];
        const targetPath = normalizeDirectoryPath(workspacePath);
        const match = items.find(
          (entry) => normalizeDirectoryPath(entry.path) === targetPath,
        );
        dispatchShareWorkspace({ type: "localHarnessWorkspace", workspaceId: match?.id ?? null });
      } catch {
        if (!cancelled) {
          dispatchShareWorkspace({ type: "localHarnessWorkspace", workspaceId: null });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [options.harnessServerHostInfo, shareWorkspace]);

  const shareFields = useMemo((): ShareField[] => {
    const workspace = shareWorkspace;
    if (!workspace) return [];

    const hostUrl = options.harnessServerHostInfo?.baseUrl?.trim() ?? "";
    const mountedUrl =
      shareLocalHarnessWorkspaceId && hostUrl
        ? buildHarnessWorkspaceBaseUrl(hostUrl, shareLocalHarnessWorkspaceId)
        : null;
    const url = mountedUrl || hostUrl;
    const collaboratorToken =
      options.harnessServerHostInfo?.clientToken?.trim() || "";
    const ownerToken =
      collaboratorToken || options.harnessServerHostInfo?.ownerToken?.trim() || "";
    return [
      {
        label: t("session.share_worker_url"),
        value: url,
        placeholder: !isDesktopRuntime()
          ? t("session.share_desktop_app_required")
          : t("session.share_starting_server"),
        hint: mountedUrl
          ? t("session.share_worker_url_phones_hint")
          : hostUrl
            ? t("session.share_worker_url_resolving_hint")
            : undefined,
      },
      {
        label: t("session.share_password"),
        value: ownerToken,
        secret: true,
        placeholder: isDesktopRuntime() ? "-" : t("session.share_desktop_app_required"),
        hint: mountedUrl
          ? t("session.share_worker_url_phones_hint")
          : t("session.share_owner_permission_hint"),
      },
      {
        label: t("session.share_collaborator_label"),
        value: collaboratorToken,
        secret: true,
        placeholder: isDesktopRuntime() ? "-" : t("session.share_desktop_app_required"),
        hint: mountedUrl
          ? t("session.share_collaborator_hint")
          : t("session.share_collaborator_host_hint"),
      },
    ];
  }, [
    options.harnessServerHostInfo,
    shareLocalHarnessWorkspaceId,
    shareWorkspace,
  ]);

  const shareNote = useMemo(() => {
    const workspace = shareWorkspace;
    if (!workspace) return null;
    if (workspace.workspaceType === "local" && options.engineInfo?.runtime === "direct") {
      return t("session.share_note_direct_runtime");
    }
    return null;
  }, [options.engineInfo, shareWorkspace]);

  const shareServiceDisabledReason = useMemo(() => {
    const workspace = shareWorkspace;
    if (!workspace) return t("session.share_select_workspace");
    const baseUrl = options.harnessServerHostInfo?.baseUrl?.trim() ?? "";
    const token =
      options.harnessServerHostInfo?.ownerToken?.trim() ||
      options.harnessServerHostInfo?.clientToken?.trim() ||
      "";
    if (!baseUrl || !token) {
      return t("session.share_local_host_not_ready");
    }
    return null;
  }, [options.harnessServerHostInfo, shareWorkspace]);

  const exportDisabledReason = useMemo(() => {
    const workspace = shareWorkspace;
    if (!workspace) return t("session.export_desktop_only_local");
    if (!isDesktopRuntime()) return t("session.export_desktop_only");
    if (options.exportWorkspaceBusy) return t("session.export_already_running");
    return null;
  }, [options.exportWorkspaceBusy, shareWorkspace]);

  return {
    shareWorkspaceId,
    shareWorkspaceOpen: Boolean(shareWorkspaceId),
    openShareWorkspace,
    closeShareWorkspace,
    shareWorkspace,
    shareWorkspaceName,
    shareWorkspaceDetail,
    shareFields,
    shareNote,
    shareServiceDisabledReason,
    exportDisabledReason,
  };
}
