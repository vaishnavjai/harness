import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const root = `${import.meta.dir}/../src`;

describe("BBFF shared Harness and Chat geometry", () => {
  test("both screens consume the shared column, dock, headline, and avatar constants", () => {
    const chat = readFileSync(`${root}/react-app/domains/bbff-chat/bbff-chat-page.tsx`, "utf8");
    const harness = readFileSync(`${root}/react-app/domains/session/chat/session-empty-hero.tsx`, "utf8");
    for (const constant of ["BBFF_CONTENT_COLUMN", "BBFF_HEADLINE", "BBFF_AVATAR_SLOT"]) {
      expect(chat).toContain(constant);
      expect(harness).toContain(constant);
    }
    expect(chat).toContain("BBFF_BOTTOM_DOCK");
  });

  test("the managed Harness DOM places suggestions before its composer dock", () => {
    const harness = readFileSync(`${root}/react-app/domains/session/chat/session-empty-hero.tsx`, "utf8");
    expect(harness.indexOf('data-empty-suggestions')).toBeLessThan(harness.indexOf("{bbffDesktop ? composerDock : null}"));
  });

  test("the shared cluster offset and 40px titlebar token serve both cluster instances", () => {
    const cluster = readFileSync(`${root}/react-app/domains/bbff-shared/bbff-top-cluster.tsx`, "utf8");
    const skin = readFileSync(`${root}/styles/bbff-skin.css`, "utf8");
    const chat = readFileSync(`${root}/react-app/domains/bbff-chat/bbff-chat-page.tsx`, "utf8");
    const session = readFileSync(`${root}/react-app/domains/session/chat/session-page.tsx`, "utf8");
    expect(cluster).toContain("BBFF_TOP_CLUSTER_OFFSET");
    expect(chat).toContain("<BbffTopCluster>");
    expect(session).toContain("<BbffTopCluster>");
    expect(skin).toContain("--bbff-titlebar-h: 40px");
  });

  test("BBFF desktop removes duplicate titlebar actions and normalizes oval bell size", () => {
    const page = readFileSync(`${root}/react-app/domains/session/chat/session-page.tsx`, "utf8");
    const chrome = readFileSync(`${root}/react-app/domains/session/sidebar/sidebar-chrome.tsx`, "utf8");
    const skin = readFileSync(`${root}/styles/bbff-skin.css`, "utf8");
    expect(page).toContain("hideActions={bbffManagedBuild && !isMobile}");
    expect(chrome).toContain("hideActions ? null");
    expect(skin).toContain("[data-notification-bell] svg { width: 24px; height: 24px; }");
  });
});
