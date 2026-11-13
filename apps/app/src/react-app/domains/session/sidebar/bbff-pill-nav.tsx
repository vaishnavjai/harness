/** @jsxImportSource react */
import { Blocks, BookOpen, Folder, LayoutGrid, PanelLeft, PanelLeftClose, Search, Settings, Share2, SquarePen, Pencil, FolderOpen, Trash2, Plus } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "../../../../i18n";
import { isMacPlatform, isWindowsPlatform } from "../../../../app/utils";
import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import { GlassSurface } from "@/react-app/design-system/bbff";
import { bbffSidebarFeatures, isBbffFeaturePathActive } from "../../../shell/bbff-features";
import { NotificationBell } from "../../../shell/notification-center";
import { PendingApprovalsButton } from "./pending-approvals-button";
import { useBrandAppName, useBrandLogoUrl } from "../../cloud/brand-theme";
import { AccountStatusMenu, type AccountStatusMenuProps } from "./account-status-menu";
import type { WorkspaceSessionGroup } from "../../../../app/types";
import { canCreateWorkspaces } from "../../../../app/lib/workspace-creation-policy";
import { usePlatform } from "../../../kernel/platform";
import { workspaceLabel } from "./utils";

type Props = {
  selectedWorkspaceId: string;
  workspaceSessionGroups: WorkspaceSessionGroup[];
  onSelectWorkspace: (id: string) => Promise<boolean> | boolean | void;
  onOpenCreateWorkspace: () => void;
  onOpenRenameWorkspace: (id: string) => void;
  onRevealWorkspace: (id: string) => void;
  onShareWorkspace?: (id: string) => void;
  onForgetWorkspace: (id: string) => void;
  newTaskDisabled: boolean;
  onCreateTaskInWorkspace: (workspaceId: string) => void;
  onOpenSessionSearch?: () => void;
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  dashboardActive?: boolean;
  onOpenDashboard?: () => void;
  extensionsActive?: boolean;
  onOpenExtensions: () => void;
  onOpenSettings: () => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  status: Omit<AccountStatusMenuProps, "onOpenAccountSettings">;
  onOpenAccountSettings: () => void;
};

function Tip({ label, expanded, children }: { label: string; expanded: boolean; children: React.ReactElement }) {
  return expanded ? children : <Tooltip><TooltipTrigger render={children} /><TooltipContent side="right">{label}</TooltipContent></Tooltip>;
}

export function BbffPillNav(props: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const platform = usePlatform();
  const appName = useBrandAppName();
  const logoUrl = useBrandLogoUrl();
  if (!isBbffManagedBuild()) return null;
  const expanded = props.sidebarOpen;
  const features = bbffSidebarFeatures();
  const label = (key: string) => t(key);
  const current = props.workspaceSessionGroups.find((group) => group.workspace.id === props.selectedWorkspaceId)?.workspace;
  const workspaceName = current ? workspaceLabel(current) : label("workspace_list.title");
  const run = (action: () => void) => () => { action(); if (expanded) props.onToggleSidebar(); };
  const row = (Icon: typeof Search, name: string, action: (() => void) | undefined, currentPage?: boolean, shortcut?: string, testId?: string) => (
    <Tip key={name} label={name} expanded={expanded}>
      <button type="button" data-testid={testId} aria-label={name} aria-current={currentPage ? "page" : undefined} disabled={!action} onClick={action ? run(action) : undefined}
        className={`flex h-11 w-full shrink-0 items-center gap-3 rounded-full px-2 text-left text-[14px] transition-colors hover:bg-[var(--bbff-surface-strong)] hover:text-[var(--bbff-text)] ${currentPage ? "bg-[var(--bbff-surface-strong)] text-[var(--bbff-text)]" : "text-[var(--bbff-text-muted)]"}`}>
        <Icon className="size-6 shrink-0" aria-hidden="true" />
        <span className={`min-w-0 flex-1 truncate transition-opacity ${expanded ? "opacity-100" : "sr-only opacity-0"}`}>{name}</span>
        {shortcut ? <span className={`shrink-0 text-[12px] text-[var(--bbff-text-tertiary)] ${expanded ? "opacity-100" : "sr-only opacity-0"}`}>{shortcut}</span> : null}
      </button>
    </Tip>
  );
  return (
    <GlassSurface as="nav" aria-label={label("bbff_pillnav.navigation")} data-bbff-pill-nav data-state={expanded ? "expanded" : "collapsed"} style={{ borderRadius: 28 }}
      className={`fixed left-6 top-1/2 z-40 flex max-h-[calc(100dvh-2rem)] -translate-y-1/2 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${expanded ? "w-[264px] items-stretch" : "w-[56px]"}`}>
      {expanded ? <div className="flex h-11 shrink-0 items-center gap-3 px-2" aria-label={appName}>
        {logoUrl ? <img src={logoUrl} alt="" className="size-6 shrink-0 object-contain" /> : <BookOpen className="size-6 shrink-0" aria-hidden="true" />}
        <span className="truncate text-[14px] text-[var(--bbff-text)]">{appName}</span>
      </div> : null}
      {row(SquarePen, label("session.new_task"), props.newTaskDisabled ? undefined : () => props.onCreateTaskInWorkspace(props.selectedWorkspaceId), false, isMacPlatform() ? "⌘N" : "Ctrl+N")}
      {row(Search, label("bbff_pillnav.search"), props.onOpenSessionSearch, false, isMacPlatform() ? "⌘⇧F" : "Ctrl+Shift+F")}
      <div className="flex h-11 w-full shrink-0 items-center gap-1 px-2"><NotificationBell align="start" bbffPill /><span className={`text-[14px] text-[var(--bbff-text-muted)] transition-opacity ${expanded ? "opacity-100" : "sr-only opacity-0"}`}>{label("notifications.title")}</span></div>
      <div className="flex h-11 w-full shrink-0 items-center gap-1 px-2"><PendingApprovalsButton selectedWorkspaceId={props.selectedWorkspaceId} workspaceSessionGroups={props.workspaceSessionGroups} onOpenSession={props.onOpenSession} /><span className={`text-[14px] text-[var(--bbff-text-muted)] transition-opacity ${expanded ? "opacity-100" : "sr-only opacity-0"}`}>{label("approvals.title")}</span></div>
      {props.onOpenDashboard ? row(Blocks, "Dashboard", props.onOpenDashboard, props.dashboardActive) : null}
      {row(LayoutGrid, label("settings.tab_extensions"), props.onOpenExtensions, props.extensionsActive)}
      {features.map((feature) => row(feature.icon, label(feature.titleKey), () => navigate(feature.path), isBbffFeaturePathActive(feature, location.pathname)))}
      <div aria-hidden="true" className="my-1 h-px w-full shrink-0 bg-[var(--bbff-border)]" />
      <DropdownMenu>
        <Tip label={workspaceName} expanded={expanded}><DropdownMenuTrigger render={<button type="button" aria-label={workspaceName} className="flex h-11 w-full shrink-0 items-center gap-3 rounded-full px-2 text-left text-[14px] text-[var(--bbff-text-muted)] hover:bg-[var(--bbff-surface-strong)]"><Folder className="size-6 shrink-0" /><span className={`min-w-0 flex-1 truncate ${expanded ? "opacity-100" : "sr-only opacity-0"}`}>{workspaceName}</span></button>} /></Tip>
        <DropdownMenuContent align="start" side="right" sideOffset={8} className="w-64 border-[var(--bbff-border)] bg-[var(--bbff-surface-strong)] text-[var(--bbff-text)] backdrop-blur-xl">
          {props.workspaceSessionGroups.map((group) => <DropdownMenuItem key={group.workspace.id} aria-current={group.workspace.id === props.selectedWorkspaceId ? "true" : undefined} onClick={run(() => { void props.onSelectWorkspace(group.workspace.id); })}>{workspaceLabel(group.workspace)}{group.workspace.id === props.selectedWorkspaceId ? " ✓" : ""}</DropdownMenuItem>)}
          {canCreateWorkspaces() ? <DropdownMenuItem onClick={props.onOpenCreateWorkspace}><Plus className="size-4" />{label("workspace_list.add_workspace")}</DropdownMenuItem> : null}
          {current ? <><DropdownMenuSeparator /><DropdownMenuItem onClick={() => props.onOpenRenameWorkspace(current.id)}><Pencil className="size-4" />{label("workspace_list.edit_name")}</DropdownMenuItem>
            {props.onShareWorkspace ? <DropdownMenuItem onClick={() => props.onShareWorkspace?.(current.id)}><Share2 className="size-4" />{label("workspace_list.share")}</DropdownMenuItem> : null}
            {current.workspaceType === "local" && platform.capabilities.revealInFileManager ? <DropdownMenuItem onClick={() => props.onRevealWorkspace(current.id)}><FolderOpen className="size-4" />{isWindowsPlatform() ? label("workspace_list.reveal_explorer") : label("workspace_list.reveal_finder")}</DropdownMenuItem> : null}
            <DropdownMenuItem variant="destructive" onClick={() => props.onForgetWorkspace(current.id)}><Trash2 className="size-4" />{label("workspace_list.remove_workspace")}</DropdownMenuItem></> : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <Tip label={label(expanded ? "bbff_pillnav.collapse" : "bbff_pillnav.expand")} expanded={expanded}><button type="button" aria-label={label(expanded ? "bbff_pillnav.collapse" : "bbff_pillnav.expand")} aria-pressed={expanded} aria-expanded={expanded} onClick={props.onToggleSidebar} className={`flex h-11 shrink-0 items-center gap-3 rounded-full border border-[var(--bbff-border)] px-2 text-[var(--bbff-text-muted)] hover:bg-[var(--bbff-surface-strong)] hover:text-[var(--bbff-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)] ${expanded ? "w-full justify-start" : "w-10 justify-center"}`}><span className="flex size-6 shrink-0 items-center justify-center">{expanded ? <PanelLeftClose size={20} aria-hidden="true" /> : <PanelLeft size={20} aria-hidden="true" />}</span><span className={`min-w-0 flex-1 truncate text-left text-[14px] transition-opacity ${expanded ? "opacity-100" : "sr-only opacity-0"}`}>{label(expanded ? "bbff_pillnav.collapse" : "bbff_pillnav.expand")}</span></button></Tip>
      {row(Settings, label("status.settings"), props.onOpenSettings)}
      <Tip label={label("bbff_pillnav.account")} expanded={expanded}><div className={`[&_[data-testid=account-status-menu]]:min-h-11 [&_[data-testid=account-status-menu]]:rounded-full [&_[data-testid=account-status-menu]]:px-2 [&_button[aria-label='Account menu']]:hidden ${expanded ? "w-full overflow-visible [&_[data-testid=account-status-menu]]:w-full" : "w-10 overflow-hidden [&_[data-testid=account-status-menu]]:w-10 [&_[data-testid=account-status-menu]]:flex-none [&_[data-testid=account-status-menu]]:justify-center [&_[data-testid=account-status-menu]]:p-0 [&_[data-testid=account-status-menu]>span:nth-child(2)]:hidden"}`}><AccountStatusMenu {...props.status} onOpenAccountSettings={props.onOpenAccountSettings} /></div></Tip>
    </GlassSurface>
  );
}
