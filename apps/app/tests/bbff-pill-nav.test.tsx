/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createPortal } from "react-dom";
import { MemoryRouter, useLocation } from "react-router";
import { bbffSidebarFeatures } from "../src/react-app/shell/bbff-features";
import { shouldDismissBbffSidebarPointerDown } from "../src/react-app/domains/session/sidebar/bbff-sidebar-dismissal";

let managed = true;
mock.module("../src/app/lib/bbff-mode", () => ({ isBbffManagedBuild: () => managed }));
mock.module("../src/react-app/domains/session/sidebar/account-status-menu", () => ({
  AccountStatusMenu: () => <button type="button" aria-label="Account menu" />,
}));
mock.module("../src/react-app/kernel/platform", () => ({ usePlatform: () => ({ capabilities: { revealInFileManager: true } }) }));
mock.module("../src/react-app/domains/cloud/brand-theme", () => ({ useBrandAppName: () => "Harness", useBrandLogoUrl: () => null }));
mock.module("../src/react-app/shell/notification-center", () => ({ NotificationBell: () => <button type="button" aria-label="Notifications" /> }));
mock.module("../src/react-app/domains/session/sidebar/pending-approvals-button", () => ({
  PendingApprovalsButton: (props: { onOpenSession: (workspaceId: string, sessionId: string) => void }) => <button type="button" aria-label="Waiting for you" onClick={() => props.onOpenSession("workspace-1", "session-1")} />,
}));
const { BbffPillNav } = await import("../src/react-app/domains/session/sidebar/bbff-pill-nav");

GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
let roots: Root[] = [];
function render(path = "/bbff", overrides: { dashboard?: boolean; dashboardActive?: boolean; extensionsActive?: boolean; newTaskDisabled?: boolean; sidebarOpen?: boolean; callbacks?: { create?: () => void; search?: () => void; dashboard?: () => void; extensions?: () => void; settings?: () => void; toggle?: () => void; openSession?: (workspaceId: string, sessionId: string) => void } } = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(<MemoryRouter initialEntries={[path]}><><BbffPillNav
    selectedWorkspaceId="workspace-1" workspaceSessionGroups={[]} onSelectWorkspace={() => {}} onOpenCreateWorkspace={() => {}} onOpenRenameWorkspace={() => {}} onRevealWorkspace={() => {}} onForgetWorkspace={() => {}}
    newTaskDisabled={overrides.newTaskDisabled ?? false} onCreateTaskInWorkspace={overrides.callbacks?.create ?? (() => {})}
    onOpenSessionSearch={overrides.callbacks?.search ?? (() => {})} onOpenDashboard={overrides.dashboard === false ? undefined : overrides.callbacks?.dashboard ?? (() => {})} dashboardActive={overrides.dashboardActive} extensionsActive={overrides.extensionsActive} onOpenExtensions={overrides.callbacks?.extensions ?? (() => {})}
    onOpenSettings={overrides.callbacks?.settings ?? (() => {})} sidebarOpen={overrides.sidebarOpen ?? false} onToggleSidebar={overrides.callbacks?.toggle ?? (() => {})}
    onOpenSession={overrides.callbacks?.openSession ?? (() => {})} onOpenAccountSettings={() => {}} status={{ clientConnected: true, harnessServerStatus: "connected", developerMode: false, showConnectionStatus: false, providerConnectedIds: [], mcpConnectedCount: 0 }}
  /><LocationRead /></></MemoryRouter>));
  return container;
}
function LocationRead() { const location = useLocation(); return <output data-testid="location">{location.pathname}</output>; }
function cleanup() { act(() => roots.forEach((root) => root.unmount())); roots = []; document.body.replaceChildren(); }
afterEach(() => { cleanup(); managed = true; });
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("BBFF pill navigation", () => {
  test("renders a labeled nav and every registered destination in order", () => {
    const container = render();
    const nav = container.querySelector("nav[aria-label='Main navigation']");
    expect(nav).toBeTruthy();
    const labels = Array.from(nav?.querySelectorAll("button[aria-label]") ?? []).map((button) => button.getAttribute("aria-label"));
    expect(labels).toEqual([
      "New session", "Search", "Notifications", "Waiting for you", "Dashboard", "Library",
      ...bbffSidebarFeatures().map((feature) => ({
        "bbff_feature.personas.title": "BBFFs",
        "bbff_feature.scheduled.title": "Scheduled",
        "bbff_feature.calendar.title": "Calendar",
        "bbff_feature.calls.title": "Calls",
      }[feature.titleKey] ?? feature.titleKey)),
      "Workspaces", "Expand menu", "Settings", "Account menu",
    ]);
    expect(nav?.querySelector('[aria-label="BBFF Chat"]')).toBeNull();
  });

  test("dashboard is omitted when its handler is absent and managed builds gate the pill", () => {
    cleanup();
    const container = render("/", { dashboard: false });
    expect(container.querySelector('[aria-label="Dashboard"]')).toBeNull();
    managed = false;
    cleanup();
    const hidden = render();
    expect(hidden.querySelector("[data-bbff-pill-nav]")).toBeNull();
  });

  test("active states, click handlers, disabled new task, and Sessions pressed state work", () => {
    const callbacks = { create: mock(() => {}), search: mock(() => {}), dashboard: mock(() => {}), extensions: mock(() => {}), settings: mock(() => {}), toggle: mock(() => {}) };
    const container = render("/personas", { callbacks, dashboardActive: true, extensionsActive: true, newTaskDisabled: true });
    expect(container.querySelector('[aria-label="Dashboard"]')?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('[aria-label="BBFF Chat"]')).toBeNull();
    expect(container.querySelector('[aria-label="Settings"]')?.getAttribute("aria-current")).toBeNull();
    expect(container.querySelector('[aria-label="BBFFs"]')?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('[aria-label="Expand menu"]')?.getAttribute("aria-pressed")).toBe("false");
    const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    act(() => button("New session")?.click());
    act(() => button("Search")?.click());
    act(() => button("Dashboard")?.click());
    act(() => button("Library")?.click());
    act(() => button("Settings")?.click());
    act(() => button("Expand menu")?.click());
    expect(callbacks.create).not.toHaveBeenCalled();
    expect(callbacks.search).toHaveBeenCalledTimes(1);
    expect(callbacks.dashboard).toHaveBeenCalledTimes(1);
    expect(callbacks.extensions).toHaveBeenCalledTimes(1);
    expect(callbacks.settings).toHaveBeenCalledTimes(1);
    expect(callbacks.toggle).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe("/personas");
    cleanup();
    const openDrawer = render("/", { sidebarOpen: true });
    expect(openDrawer.querySelector('[aria-label="Collapse menu"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  test("the pending approvals button sits right after the bell and opens sessions through the nav", () => {
    const openSession = mock(() => {});
    const container = render("/", { callbacks: { openSession } });
    const labels = Array.from(container.querySelectorAll("nav button[aria-label]")).map((button) => button.getAttribute("aria-label"));
    expect(labels.indexOf("Waiting for you")).toBe(labels.indexOf("Notifications") + 1);
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Waiting for you"]')?.click());
    expect(openSession).toHaveBeenCalledWith("workspace-1", "session-1");
  });

  test("outside pointer dismissal ignores body portaled menus and dialogs", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(createPortal(<>
      <div role="menu"><button>Menu item</button></div>
      <div data-slot="dropdown-menu-content"><button>Account item</button></div>
      <div role="dialog"><button>Rename</button></div>
    </>, document.body)));
    const sidebar = document.createElement("aside");
    const pill = document.createElement("nav");
    const outside = document.createElement("main");
    const targets = [
      document.body.querySelector('[role="menu"] button'),
      document.body.querySelector('[data-slot="dropdown-menu-content"] button'),
      document.body.querySelector('[role="dialog"] button'),
    ];
    for (const target of targets) {
      expect(target).toBeTruthy();
      if (target) expect(shouldDismissBbffSidebarPointerDown(target, sidebar, pill)).toBe(false);
    }
    expect(shouldDismissBbffSidebarPointerDown(outside, sidebar, pill)).toBe(true);
    expect(shouldDismissBbffSidebarPointerDown(sidebar, sidebar, pill)).toBe(false);
    expect(shouldDismissBbffSidebarPointerDown(pill, sidebar, pill)).toBe(false);
  });
});
