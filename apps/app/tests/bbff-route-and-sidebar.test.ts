import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

const appRootPath = fileURLToPath(
  new URL("../src/react-app/shell/app-root.tsx", import.meta.url),
);
const sessionRoutePath = fileURLToPath(
  new URL("../src/react-app/shell/session-route.tsx", import.meta.url),
);
const appSidebarPath = fileURLToPath(
  new URL("../src/react-app/domains/session/sidebar/app-sidebar.tsx", import.meta.url),
);

describe("BBFF route and sidebar entry", () => {
  test("app-root.tsx registers /bbff and /bbff/:chatId routes with SessionRoute", () => {
    const source = readFileSync(appRootPath, "utf8");
    expect(source).toContain('path="/bbff/:chatId"');
    expect(source).toContain('path="/bbff"');
    expect(source).toContain('id="BbffChatRoute"');
  });

  test("session-route.tsx reads chatId param and mounts BbffChatPage in mainContentTakeover", () => {
    const source = readFileSync(sessionRoutePath, "utf8");
    expect(source).toContain("useParams");
    expect(source).toContain("bbffRouteActive");
    expect(source).toContain("<BbffChatPage");
    expect(source).toContain('primaryTitle={bbffRouteActive ? "BBFF Chat"');
  });

  test("app-sidebar.tsx registers BBFF Chat destination with MessageSquare icon next to Extensions", () => {
    const source = readFileSync(appSidebarPath, "utf8");
    expect(source).toContain("MessageSquare");
    expect(source).toContain('label="BBFF Chat"');
    expect(source).toContain('active={location.pathname.startsWith("/bbff")}');
    expect(source).toContain('onSelect={() => navigate("/bbff")}');

    const extensionsIndex = source.indexOf('label={t("settings.tab_extensions")}');
    const bbffIndex = source.indexOf('label="BBFF Chat"');
    expect(extensionsIndex).toBeGreaterThan(-1);
    expect(bbffIndex).toBeGreaterThan(extensionsIndex);
  });
});
