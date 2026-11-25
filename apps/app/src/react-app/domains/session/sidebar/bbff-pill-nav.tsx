/** @jsxImportSource react */
import { AnimatePresence, motion } from "motion/react";
import { Blocks, BookOpen, Folder, LayoutGrid, PanelLeft, PanelLeftClose, Search, Settings, Share2, SquarePen, Pencil, FolderOpen, Trash2, Plus } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "../../../../i18n";
import { isMacPlatform, isWindowsPlatform } from "../../../../app/utils";
import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import { GlassSurface, bbffMotion, enterProps, exitProps, rowStagger, useBbffReducedMotion } from "@/react-app/design-system/bbff";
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

const MotionGlassSurface = motion.create(GlassSurface);
const SKIN_SCOPE = { "data-bbff-skin": "dark", "data-theme": "dark" } as const;
const KEEP_POSITION = { layout: "position", transition: bbffMotion.spring.gentle } as const;

function Tip({ label, expanded, children }: { label: string; expanded: boolean; children: React.ReactElement }) {
  return expanded ? children : <Tooltip><TooltipTrigger render={children} /><TooltipContent side="right">{label}</TooltipContent></Tooltip>;
}

export function BbffPillNav(props: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const platform = usePlatform();
  const appName = useBrandAppName();
  const logoUrl = useBrandLogoUrl();
  const reduced = useBbffReducedMotion();
  if (!isBbffManagedBuild()) return null;
  const expanded = props.sidebarOpen;
  const features = bbffSidebarFeatures();
  const label = (key: string) => t(key);
  const current = props.workspaceSessionGroups.find((group) => group.workspace.id === props.selectedWorkspaceId)?.workspace;
  const workspaceName = current ? workspaceLabel(current) : label("workspace_list.title");
  let labelOrder = 0;
  const labelTransition = () => ({ duration: reduced ? bbffMotion.reducedDuration : bbffMotion.duration.fast * (expanded ? 1 : bbffMotion.exitRatio), delay: expanded && !reduced ? bbffMotion.stagger.labelSettle + rowStagger(labelOrder++, reduced) : 0 });
  const fadeLabel = (className: string, children: React.ReactNode) => <motion.span initial={false} animate={{ opacity: expanded ? 1 : 0 }} transition={labelTransition()} className={`${className} ${expanded ? "" : "sr-only"}`}>{children}</motion.span>;
  const run = (action: () => void) => () => { action(); if (expanded) props.onToggleSidebar(); };
  const row = (Icon: typeof Search, name: string, action: (() => void) | undefined, currentPage?: boolean, shortcut?: string, testId?: string) => (
    <Tip key={name} label={name} expanded={expanded}>
      <motion.button {...KEEP_POSITION} type="button" data-bbff-pill-row="" data-testid={testId} aria-label={name} aria-current={currentPage ? "page" : undefined} disabled={!action} onClick={action ? run(action) : undefined}
        className={`flex h-11 w-full shrink-0 items-center gap-3 rounded-full px-2 text-left text-[14px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)] disabled:cursor-not-allowed disabled:opacity-60 ${currentPage ? "text-[var(--bbff-text)]" : "text-[var(--bbff-text-muted)]"}`}>
        {currentPage ? <motion.span layoutId="bbff-pill-current" data-bbff-pill-current="" transition={bbffMotion.spring.ui} style={{ borderRadius: 9999 }} className="absolute inset-0 bg-[var(--bbff-surface-strong)]" /> : null}
        <Icon className="size-6 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        {fadeLabel("min-w-0 flex-1 truncate", name)}
        {shortcut ? fadeLabel("shrink-0 text-[12px] text-[var(--bbff-text-tertiary)]", shortcut) : null}
      </motion.button>
    </Tip>
  );
  const enter = enterProps({ y: 8, duration: "fast" }, reduced);
  return (
    <TooltipProvider delay={bbffMotion.tooltip.delay} timeout={bbffMotion.tooltip.groupTimeout}>
    <AnimatePresence>{expanded ? <motion.div key="scrim" aria-hidden="true" data-bbff-pill-scrim="" initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: bbffMotion.duration.base, ease: bbffMotion.ease.standard } }} exit={exitProps("base", reduced)} className="pointer-events-none fixed inset-0 z-30 bg-[var(--bbff-scrim)]" /> : null}</AnimatePresence>
    <MotionGlassSurface as="nav" layout {...enter} transition={{ ...enter.transition, layout: bbffMotion.spring.gentle }} aria-label={label("bbff_pillnav.navigation")} data-bbff-pill-nav data-state={expanded ? "expanded" : "collapsed"} style={{ borderRadius: 28 }}
      className={`fixed left-6 top-1/2 z-40 flex max-h-[calc(100dvh-2rem)] -translate-y-1/2 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${expanded ? "w-[264px] items-stretch" : "w-[56px]"}`}>
      {expanded ? <motion.div {...KEEP_POSITION} className="flex h-11 shrink-0 items-center gap-3 px-2" aria-label={appName}>
        {logoUrl ? <img src={logoUrl} alt="" className="size-6 shrink-0 object-contain" /> : <BookOpen className="size-6 shrink-0" aria-hidden="true" />}
        <span className="truncate text-[14px] text-[var(--bbff-text)]">{appName}</span>
      </motion.div> : null}
      {row(SquarePen, label("session.new_task"), props.newTaskDisabled ? undefined : () => props.onCreateTaskInWorkspace(props.selectedWorkspaceId), false, isMacPlatform() ? "⌘N" : "Ctrl+N")}
      {row(Search, label("bbff_pillnav.search"), props.onOpenSessionSearch, false, isMacPlatform() ? "⌘⇧F" : "Ctrl+Shift+F")}
      <motion.div {...KEEP_POSITION} className="flex h-11 w-full shrink-0 items-center gap-1 px-2"><NotificationBell align="start" bbffPill />{fadeLabel("text-[14px] text-[var(--bbff-text-muted)]", label("notifications.title"))}</motion.div>
      <motion.div {...KEEP_POSITION} className="flex h-11 w-full shrink-0 items-center gap-1 px-2"><PendingApprovalsButton selectedWorkspaceId={props.selectedWorkspaceId} workspaceSessionGroups={props.workspaceSessionGroups} onOpenSession={props.onOpenSession} />{fadeLabel("text-[14px] text-[var(--bbff-text-muted)]", label("approvals.title"))}</motion.div>
      {props.onOpenDashboard ? row(Blocks, "Dashboard", props.onOpenDashboard, props.dashboardActive) : null}
      {row(LayoutGrid, label("settings.tab_extensions"), props.onOpenExtensions, props.extensionsActive)}
      {features.map((feature) => row(feature.icon, label(feature.titleKey), () => navigate(feature.path), isBbffFeaturePathActive(feature, location.pathname)))}
      <motion.div {...KEEP_POSITION} aria-hidden="true" className="my-1 h-px w-full shrink-0 bg-[var(--bbff-border)]" />
      <DropdownMenu>
        <Tip label={workspaceName} expanded={expanded}><DropdownMenuTrigger render={<motion.button {...KEEP_POSITION} type="button" data-bbff-pill-row="" aria-label={workspaceName} className="flex h-11 w-full shrink-0 items-center gap-3 rounded-full px-2 text-left text-[14px] text-[var(--bbff-text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)]"><Folder className="size-6 shrink-0" strokeWidth={1.75} />{fadeLabel("min-w-0 flex-1 truncate", workspaceName)}</motion.button>} /></Tip>
        <DropdownMenuContent {...SKIN_SCOPE} align="start" side="right" sideOffset={8} className="w-64 border-[var(--bbff-border)] bg-[var(--bbff-surface-strong)] text-[var(--bbff-text)] backdrop-blur-xl">
          {props.workspaceSessionGroups.map((group) => <DropdownMenuItem key={group.workspace.id} aria-current={group.workspace.id === props.selectedWorkspaceId ? "true" : undefined} onClick={run(() => { void props.onSelectWorkspace(group.workspace.id); })}>{workspaceLabel(group.workspace)}{group.workspace.id === props.selectedWorkspaceId ? " ✓" : ""}</DropdownMenuItem>)}
          {canCreateWorkspaces() ? <DropdownMenuItem onClick={props.onOpenCreateWorkspace}><Plus className="size-4" />{label("workspace_list.add_workspace")}</DropdownMenuItem> : null}
          {current ? <><DropdownMenuSeparator /><DropdownMenuItem onClick={() => props.onOpenRenameWorkspace(current.id)}><Pencil className="size-4" />{label("workspace_list.edit_name")}</DropdownMenuItem>
            {props.onShareWorkspace ? <DropdownMenuItem onClick={() => props.onShareWorkspace?.(current.id)}><Share2 className="size-4" />{label("workspace_list.share")}</DropdownMenuItem> : null}
            {current.workspaceType === "local" && platform.capabilities.revealInFileManager ? <DropdownMenuItem onClick={() => props.onRevealWorkspace(current.id)}><FolderOpen className="size-4" />{isWindowsPlatform() ? label("workspace_list.reveal_explorer") : label("workspace_list.reveal_finder")}</DropdownMenuItem> : null}
            <DropdownMenuItem variant="destructive" onClick={() => props.onForgetWorkspace(current.id)}><Trash2 className="size-4" />{label("workspace_list.remove_workspace")}</DropdownMenuItem></> : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <Tip label={label(expanded ? "bbff_pillnav.collapse" : "bbff_pillnav.expand")} expanded={expanded}><motion.button {...KEEP_POSITION} type="button" data-bbff-pill-row="" aria-label={label(expanded ? "bbff_pillnav.collapse" : "bbff_pillnav.expand")} aria-pressed={expanded} aria-expanded={expanded} onClick={props.onToggleSidebar} className={`flex h-11 shrink-0 items-center gap-3 rounded-full border border-[var(--bbff-border)] px-2 text-[var(--bbff-text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)] ${expanded ? "w-full justify-start" : "w-10 justify-center"}`}><span className="flex size-6 shrink-0 items-center justify-center">{expanded ? <PanelLeftClose size={20} strokeWidth={1.75} aria-hidden="true" /> : <PanelLeft size={20} strokeWidth={1.75} aria-hidden="true" />}</span>{fadeLabel("min-w-0 flex-1 truncate text-left text-[14px]", label(expanded ? "bbff_pillnav.collapse" : "bbff_pillnav.expand"))}</motion.button></Tip>
      {row(Settings, label("status.settings"), props.onOpenSettings)}
      <Tip label={label("bbff_pillnav.account")} expanded={expanded}><motion.div {...KEEP_POSITION} className={`[&_[data-testid=account-status-menu]]:min-h-11 [&_[data-testid=account-status-menu]]:rounded-full [&_[data-testid=account-status-menu]]:px-2 [&_button[aria-label='Account menu']]:hidden ${expanded ? "w-full overflow-visible [&_[data-testid=account-status-menu]]:w-full" : "w-10 overflow-hidden [&_[data-testid=account-status-menu]]:w-10 [&_[data-testid=account-status-menu]]:flex-none [&_[data-testid=account-status-menu]]:justify-center [&_[data-testid=account-status-menu]]:p-0 [&_[data-testid=account-status-menu]>span:nth-child(2)]:hidden"}`}><AccountStatusMenu {...props.status} onOpenAccountSettings={props.onOpenAccountSettings} /></motion.div></Tip>
    </MotionGlassSurface>
    </TooltipProvider>
  );
}
