/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { readFileSync } from "node:fs";

let managed = true;
mock.module("../src/app/lib/bbff-mode", () => ({ isBbffManagedBuild: () => managed }));
mock.module("../src/react-app/domains/session/sidebar/account-status-menu", () => ({ AccountStatusMenu: () => <button type="button" data-testid="account-status-menu" /> }));
mock.module("../src/react-app/kernel/platform", () => ({ usePlatform: () => ({ capabilities: { revealInFileManager: true } }) }));
mock.module("../src/react-app/domains/cloud/brand-theme", () => ({ useBrandAppName: () => "Harness", useBrandLogoUrl: () => null }));
mock.module("../src/react-app/shell/notification-center", () => ({ NotificationBell: () => <button type="button" aria-label="Notifications" /> }));
const { BbffPillNav } = await import("../src/react-app/domains/session/sidebar/bbff-pill-nav");
const { useSidebarSessionEffects } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
const { useUiStateStore } = await import("../src/react-app/shell/ui-state-store");
const { shouldDismissBbffSidebarPointerDown } = await import("../src/react-app/domains/session/sidebar/bbff-sidebar-dismissal");
GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
let roots: Root[] = [];
function StatefulNav() {
  const [open, setOpen] = useState(false);
  return <BbffPillNav selectedWorkspaceId="w1" workspaceSessionGroups={[
    { workspace: { id: "w1", name: "Current", path: "C:/current", preset: "", workspaceType: "local" }, sessions: [], status: "ready" },
    { workspace: { id: "w2", name: "Other", path: "C:/other", preset: "", workspaceType: "local" }, sessions: [], status: "ready" },
  ]} onSelectWorkspace={() => {}} onOpenCreateWorkspace={() => {}} onOpenRenameWorkspace={() => {}} onRevealWorkspace={() => {}} onForgetWorkspace={() => {}}
    newTaskDisabled={false} onCreateTaskInWorkspace={() => {}} onOpenSessionSearch={() => {}} onOpenExtensions={() => {}} onOpenSettings={() => {}}
    sidebarOpen={open} onToggleSidebar={() => setOpen((value) => !value)} status={{ clientConnected: true, harnessServerStatus: "connected", developerMode: false, showConnectionStatus: false, providerConnectedIds: [], mcpConnectedCount: 0 }} onOpenAccountSettings={() => {}} />;
}
function SidebarEffects({ status, selectedSessionId = null }: { status: string; selectedSessionId?: string | null }) {
  useSidebarSessionEffects({ selectedWorkspaceId: "effects-workspace", selectedSessionId, sessionStatusById: { "session-1": status } });
  return null;
}
function render() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  act(() => root.render(<MemoryRouter><StatefulNav /></MemoryRouter>));
  return container;
}
function cleanup() { act(() => roots.forEach((root) => root.unmount())); roots = []; document.body.replaceChildren(); }
afterEach(() => {
  cleanup(); managed = true;
  useSessionManagementStore.setState({ unreadIds: [] });
  useUiStateStore.setState({ expandedWorkspaceIds: [] });
});
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("BBFF one oval", () => {
  test("uses one persistent nav whose state and toggle aria state change together", () => {
    const view = render();
    const nav = view.querySelector("[data-bbff-pill-nav]");
    expect(nav?.getAttribute("data-state")).toBe("collapsed");
    act(() => view.querySelector<HTMLButtonElement>("[aria-label='Expand menu']")?.click());
    expect(view.querySelector("[data-bbff-pill-nav]")).toBe(nav);
    expect(nav?.getAttribute("data-state")).toBe("expanded");
    expect(view.querySelector("[aria-label='Collapse menu']")?.getAttribute("aria-expanded")).toBe("true");
    expect(nav?.querySelector("[aria-label='Harness']")).toBeTruthy();
    expect(nav?.textContent).toContain("Current");
  });

  test("dismissal exempts the oval and portaled menus, and outside targets collapse", () => {
    const nav = document.createElement("nav"); nav.dataset.bbffPillNav = "";
    const inside = document.createElement("button"); nav.append(inside);
    const outside = document.createElement("main");
    const menu = document.createElement("div"); menu.setAttribute("role", "menu");
    const titleToggle = document.createElement("button"); titleToggle.dataset.sidebarToggle = "main";
    expect(shouldDismissBbffSidebarPointerDown(inside, null, nav)).toBe(false);
    expect(shouldDismissBbffSidebarPointerDown(menu, null, nav)).toBe(false);
    expect(shouldDismissBbffSidebarPointerDown(titleToggle, null, nav)).toBe(false);
    expect(shouldDismissBbffSidebarPointerDown(outside, null, nav)).toBe(true);
  });

  test("the extracted unread and workspace effects still update their stores", () => {
    const container = document.createElement("div"); document.body.append(container);
    const root = createRoot(container); roots.push(root);
    act(() => root.render(<MemoryRouter><SidebarEffects status="thinking" /></MemoryRouter>));
    expect(useUiStateStore.getState().expandedWorkspaceIds).toContain("effects-workspace");
    act(() => root.render(<MemoryRouter><SidebarEffects status="idle" /></MemoryRouter>));
    expect(useSessionManagementStore.getState().unreadIds).toContain("session-1");
    act(() => root.render(<MemoryRouter><SidebarEffects status="idle" selectedSessionId="session-1" /></MemoryRouter>));
    expect(useSessionManagementStore.getState().unreadIds).not.toContain("session-1");
  });

  test("the BBFF desktop wrapper omits AppSidebar while keeping its effect hook and title controls", () => {
    const source = readFileSync("src/react-app/domains/session/chat/session-page.tsx", "utf8");
    expect(source).toContain("!(bbffManagedBuild && !isMobile) ? <AppSidebar");
    expect(source).toContain("useSidebarSessionEffects({");
    expect(source).toContain("keepVisibleWhenOpen={bbffManagedBuild && !isMobile}");
  });
});
