import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const app = resolve(import.meta.dir, "../src");
GlobalRegistrator.register({ url: "http://localhost/" });
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("BBFF shell history and drawer styling", () => {
  test("limits drawer glass margins to expanded state and hides collapsed drawers", () => {
    const css = readFileSync(resolve(app, "styles/bbff-skin.css"), "utf8");
    const sidebar = readFileSync(resolve(app, "components/ui/sidebar.tsx"), "utf8");
    expect(css).toContain('[data-slot="sidebar"][data-state="expanded"] > [data-slot="sidebar-container"]');
    expect(css).toContain('[data-slot="sidebar"][data-state="collapsed"] > [data-slot="sidebar-container"] { visibility: hidden; pointer-events: none; margin: 0; border: 0; backdrop-filter: none; transition: left 180ms ease-out, right 180ms ease-out, width 180ms ease-out, visibility 0s linear 180ms; }');
    expect(sidebar).toContain('inert={state === "collapsed" && collapsible === "offcanvas"}');
    const closedContainer = document.createElement("div");
    closedContainer.setAttribute("inert", "");
    expect(closedContainer.inert).toBe(true);
  });

  test("hides the pill scrollbar and keeps one drawer offset", () => {
    const css = readFileSync(resolve(app, "styles/bbff-skin.css"), "utf8");
    const page = readFileSync(resolve(app, "react-app/domains/session/chat/session-page.tsx"), "utf8");
    expect(css).toContain('[data-bbff-skin] [data-bbff-pill-nav] { scrollbar-width: none; overflow-x: hidden; }');
    expect(css).toContain('[data-bbff-skin] [data-bbff-pill-nav]::-webkit-scrollbar { display: none; }');
    expect(page.match(/drawer: "\*\*:data-\[slot=sidebar-container\]:left-20"/g)).toHaveLength(1);
    expect(page).toContain('!props.primarySlot && !hasMainContentTakeover && <BbffHarnessHistory');
    expect(page).toContain('onOpenSession(selectedWorkspaceId, id)');
    expect(page).toContain('data-bbff-skin={bbffManagedBuild && !isMobile ? "dark" : undefined}');
  });
});
