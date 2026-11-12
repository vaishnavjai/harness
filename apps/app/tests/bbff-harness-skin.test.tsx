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

  test("uses the shared dock geometry and a flex column for the managed Harness hero", () => {
    const hero = readFileSync(`${root}/react-app/domains/session/chat/session-empty-hero.tsx`, "utf8");
    const sessionPage = readFileSync(`${root}/react-app/domains/session/chat/session-page.tsx`, "utf8");
    const chat = readFileSync(`${root}/react-app/domains/bbff-chat/bbff-chat-page.tsx`, "utf8");
    const layout = readFileSync(`${root}/react-app/design-system/bbff/layout.ts`, "utf8");
    expect(hero).toContain("flex min-h-0 flex-1 flex-col");
    expect(sessionPage).toContain("flex h-full min-h-0 flex-1 justify-center overflow-y-auto");
    expect(sessionPage).toContain("flex min-h-0 flex-1 justify-center");
    expect(hero).toContain("BBFF_BOTTOM_DOCK");
    expect(chat).toContain("BBFF_BOTTOM_DOCK");
    expect(hero).toContain("BBFF_CONTENT_COLUMN");
    expect(chat).toContain("BBFF_CONTENT_COLUMN");
    expect(layout).toContain('"shrink-0 px-4 pb-3 pt-2 sm:px-6"');
  });

  test("keeps every composer styling hook and defines each skin selector once", () => {
    const composer = readFileSync(`${root}/react-app/domains/session/surface/composer/composer.tsx`, "utf8");
    const css = readFileSync(`${root}/styles/bbff-skin-harness.css`, "utf8");
    for (const hook of ["data-composer-editor", "data-composer-input", "data-composer-toolbar", "data-composer-attach-controls", "data-composer-settings", "data-composer-actions"]) {
      expect(composer).toContain(hook);
    }
    for (const hook of ["[data-composer-editor]", "[data-composer-input]", "[data-composer-toolbar]", "[data-composer-attach-controls]", "[data-composer-settings]", "[data-composer-actions]"]) {
      expect(css.split(`${hook} {`).length - 1).toBe(1);
    }
  });

  test("vertically centres the composer placeholder with the controls", () => {
    const editor = readFileSync(`${root}/react-app/domains/session/surface/composer/editor.tsx`, "utf8");
    const css = readFileSync(`${root}/styles/bbff-skin-harness.css`, "utf8");
    expect(editor).toContain("data-composer-placeholder");
    expect(css).toContain("[data-composer-input] [data-composer-placeholder] { top: 50%; transform: translateY(-50%); }");
  });

  test("sizes the managed notification bell and distinguishes the Scheduled feature icon", () => {
    const nav = readFileSync(`${root}/react-app/domains/session/sidebar/bbff-pill-nav.tsx`, "utf8");
    const notification = readFileSync(`${root}/react-app/shell/notification-center.tsx`, "utf8");
    const scheduled = readFileSync(`${root}/react-app/shell/features/scheduled.ts`, "utf8");
    expect(nav).toContain('<NotificationBell align="start" bbffPill />');
    expect(nav).toContain("items-center gap-1 px-2");
    expect(notification).toContain("bbffPill ? 1.75 : 1.5");
    expect(notification).toContain("-ml-2 h-10 w-10");
    expect(notification).toContain('bbffPill ? "size-6" : undefined');
    expect(scheduled).toContain("icon: CalendarClock");
    expect(scheduled).not.toContain("icon: Bell");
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

  test("the voice button sits in the composer actions before send and only when a voice launcher is provided", () => {
    const composer = readFileSync(`${root}/react-app/domains/session/surface/composer/composer.tsx`, "utf8");
    const dock = readFileSync(`${root}/react-app/domains/bbff-voice/harness-voice-dock.tsx`, "utf8");
    const actions = composer.indexOf("<div data-composer-actions");
    const button = composer.indexOf("<BbffVoiceMicButton />");
    expect(actions).toBeGreaterThan(-1);
    expect(button).toBeGreaterThan(actions);
    expect(button).toBeLessThan(composer.indexOf("<button", actions));
    expect(dock).toContain("useContext(BbffVoiceLaunchContext)");
    expect(dock).toContain("if (!launch) return null;");
  });

  test("the voice button adds no composer CSS rule, so the 64 px pill and the UI7d centring stay", () => {
    const css = readFileSync(`${root}/styles/bbff-skin-harness.css`, "utf8");
    const dock = readFileSync(`${root}/react-app/domains/bbff-voice/harness-voice-dock.tsx`, "utf8");
    expect(css).not.toMatch(/voice/i);
    expect(css.split("[data-composer-actions] {").length - 1).toBe(1);
    expect(css).toContain("[data-composer-input] [data-composer-placeholder] { top: 50%; transform: translateY(-50%); }");
    expect(dock).not.toMatch(/<style|\.css["']|data-composer-voice/);
  });
});
