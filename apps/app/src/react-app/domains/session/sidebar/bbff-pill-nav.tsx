/** @jsxImportSource react */
import { Blocks, LayoutGrid, MessageSquare, PanelLeft, Search, Settings, SquarePen } from "lucide-react";
import { useLocation, useNavigate } from "react-router";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "../../../../i18n";
import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import { GlassSurface, PillIconButton } from "@/react-app/design-system/bbff";
import { bbffSidebarFeatures, isBbffFeaturePathActive } from "../../../shell/bbff-features";
import { AccountStatusMenu, type AccountStatusMenuProps } from "./account-status-menu";

type Props = {
  selectedWorkspaceId: string;
  newTaskDisabled: boolean;
  onCreateTaskInWorkspace: (workspaceId: string) => void;
  onOpenSessionSearch?: () => void;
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

function Tip({ label, children }: { label: string; children: React.ReactElement }) {
  return <Tooltip><TooltipTrigger render={children} /><TooltipContent side="right">{label}</TooltipContent></Tooltip>;
}

export function BbffPillNav(props: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  if (!isBbffManagedBuild()) return null;
  const features = bbffSidebarFeatures();
  const label = (key: string) => t(key);
  return (
    <GlassSurface
      as="nav"
      aria-label={label("bbff_pillnav.navigation")}
      data-bbff-pill-nav
      style={{ backgroundColor: "rgba(10,10,12,0.72)" }}
      className="fixed left-6 top-1/2 z-20 flex max-h-[calc(100dvh-2rem)] -translate-y-1/2 flex-col items-center gap-1 overflow-y-auto p-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [--bbff-border:rgba(255,255,255,0.22)] [--bbff-border-strong:rgba(255,255,255,0.48)] [--bbff-text-muted:rgba(255,255,255,0.72)] [--bbff-text:#fff] [--bbff-surface-strong:rgba(255,255,255,0.16)]"
    >
      <Tip label={label("session.new_task")}><PillIconButton className="[&_svg]:size-6" icon={SquarePen} label={label("session.new_task")} disabled={props.newTaskDisabled} onClick={() => props.onCreateTaskInWorkspace(props.selectedWorkspaceId)} /></Tip>
      <Tip label={label("bbff_pillnav.search")}><PillIconButton className="[&_svg]:size-6" icon={Search} label={label("bbff_pillnav.search")} onClick={props.onOpenSessionSearch} /></Tip>
      {props.onOpenDashboard ? <Tip label="Dashboard"><PillIconButton className="[&_svg]:size-6" icon={Blocks} label="Dashboard" current={props.dashboardActive} onClick={props.onOpenDashboard} /></Tip> : null}
      <Tip label={label("settings.tab_extensions")}><PillIconButton className="[&_svg]:size-6" icon={LayoutGrid} label={label("settings.tab_extensions")} current={props.extensionsActive} onClick={props.onOpenExtensions} /></Tip>
      <Tip label={label("bbff_pillnav.chat")}><PillIconButton className="[&_svg]:size-6" icon={MessageSquare} label={label("bbff_pillnav.chat")} current={location.pathname.startsWith("/bbff")} onClick={() => navigate("/bbff")} /></Tip>
      {features.map((feature) => {
        const featureLabel = label(feature.titleKey);
        return <Tip key={feature.id} label={featureLabel}><PillIconButton className="[&_svg]:size-6" icon={feature.icon} label={featureLabel} current={isBbffFeaturePathActive(feature, location.pathname)} onClick={() => navigate(feature.path)} /></Tip>;
      })}
      <Tip label={label("bbff_pillnav.sessions")}><PillIconButton className="[&_svg]:size-6" icon={PanelLeft} label={label("bbff_pillnav.sessions")} pressed={props.sidebarOpen} onClick={props.onToggleSidebar} /></Tip>
      <div aria-hidden="true" className="my-1 h-px w-7 shrink-0 bg-white/20" />
      <Tip label={label("status.settings")}><PillIconButton className="[&_svg]:size-6" icon={Settings} label={label("status.settings")} onClick={props.onOpenSettings} /></Tip>
      <Tip label={label("bbff_pillnav.account")}><div className="w-10 [&_[data-testid=account-status-menu]]:size-10 [&_[data-testid=account-status-menu]]:flex-none [&_[data-testid=account-status-menu]]:justify-center [&_[data-testid=account-status-menu]]:rounded-full [&_[data-testid=account-status-menu]]:p-0 [&_[data-testid=account-status-menu]>span:nth-child(2)]:hidden [&_button[aria-label='Account menu']]:hidden">
        <AccountStatusMenu {...props.status} onOpenAccountSettings={props.onOpenAccountSettings} />
      </div></Tip>
    </GlassSurface>
  );
}
