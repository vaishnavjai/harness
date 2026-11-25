import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const app = resolve(import.meta.dir, "../src");
GlobalRegistrator.register({ url: "http://localhost/" });
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("BBFF shell history and one oval styling", () => {
  test("removes the unreachable BBFF drawer skin and keeps mobile offcanvas support", () => {
    const css = readFileSync(resolve(app, "styles/bbff-skin.css"), "utf8");
    const sidebar = readFileSync(resolve(app, "components/ui/sidebar.tsx"), "utf8");
    expect(css).not.toContain('[data-slot="sidebar"][data-state="expanded"] > [data-slot="sidebar-container"]');
    expect(css).not.toContain('[data-slot="sidebar"][data-state="collapsed"] > [data-slot="sidebar-container"]');
    expect(sidebar).toContain('inert={state === "collapsed" && collapsible === "offcanvas"}');
    const closedContainer = document.createElement("div");
    closedContainer.setAttribute("inert", "");
    expect(closedContainer.inert).toBe(true);
  });

  test("hides the pill scrollbar and keeps the content offset", () => {
    const css = readFileSync(resolve(app, "styles/bbff-skin.css"), "utf8");
    const page = readFileSync(resolve(app, "react-app/domains/session/chat/session-page.tsx"), "utf8");
    expect(css).toContain('[data-bbff-skin] [data-bbff-pill-nav] { scrollbar-width: none; overflow-x: hidden; }');
    expect(css).toContain('[data-bbff-skin] [data-bbff-pill-nav]::-webkit-scrollbar { display: none; }');
    expect(page).toContain('content: "ml-20"');
    expect(page).not.toContain('drawer: "**:data-[slot=sidebar-container]');
    expect(page).toContain('!props.primarySlot && !hasMainContentTakeover && <BbffHarnessTopCluster');
    expect(page).toContain('onOpenSession(selectedWorkspaceId, sessionId)');
    expect(page).toContain('data-bbff-skin={bbffManagedBuild && !isMobile ? "dark" : undefined}');
  });
});
