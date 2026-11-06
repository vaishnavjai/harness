import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const root = `${import.meta.dir}/../src`;

describe("BBFF Harness skin", () => {
  test("keeps the existing headline and reserves an empty avatar slot only in managed builds", () => {
    const hero = readFileSync(`${root}/react-app/domains/session/chat/session-empty-hero.tsx`, "utf8");
    expect(hero).toContain('data-testid="bbff-harness-avatar-slot"');
    expect(hero).toContain("const bbffDesktop = isBbffManagedBuild() && !isMobile;");
    expect(hero).toContain("bbffDesktop ? <>");
    expect(hero).toContain("What do you need done?");
    expect(hero).toContain("GradientHeadline");
    expect(hero).toContain(": <h2 className=");
  });

  test("retains the composer submission and stop handlers", () => {
    const composer = readFileSync(`${root}/react-app/domains/session/chat/new-task-composer.tsx`, "utf8");
    const surfaceComposer = readFileSync(`${root}/react-app/domains/session/surface/composer/composer.tsx`, "utf8");
    const autoMode = readFileSync(`${root}/react-app/domains/session/surface/composer/session-auto-mode.tsx`, "utf8");
    expect(composer).toContain("onSend={handleRunTask}");
    expect(surfaceComposer).toContain("void props.onStop()");
    expect(surfaceComposer).toContain("data-composer-toolbar");
    expect(autoMode).toContain('data-testid="auto-mode-badge"');
  });

  test("imports the scoped skin and uses only tokens, white glass alphas, and status tints", () => {
    const index = readFileSync(`${root}/app/index.css`, "utf8");
    const css = readFileSync(`${root}/styles/bbff-skin-harness.css`, "utf8");
    expect(index).toContain('@import "../styles/bbff-skin-harness.css";');
    expect(css).toContain("[data-bbff-skin]");
    const colors = css.match(/#[\da-fA-F]{3,8}|rgba?\([^)]*\)/g) ?? [];
    expect(colors.filter((color) => !/^rgba\(255,255,255,0\.(?:04|06|07|10|16|22|45)\)$/.test(color) && !/^rgba\(255,190,70,0\.(?:08|35)\)$/.test(color))).toEqual([]);
  });

  test("keeps permission action callbacks", () => {
    const approval = readFileSync(`${root}/react-app/domains/session/chat/permission-approval-modal.tsx`, "utf8");
    expect(approval).toContain('respondPermission?.(props.permission.id, "reject")');
    expect(approval).toContain('respondPermission?.(props.permission.id, "once")');
  });
});
