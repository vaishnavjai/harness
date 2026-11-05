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

  test("app-sidebar.tsx omits the BBFF Chat destination", () => {
    const source = readFileSync(appSidebarPath, "utf8");
    expect(source).not.toContain('label="BBFF Chat"');
    expect(source).toContain("bbffSidebarFeatures().map");
  });
});
