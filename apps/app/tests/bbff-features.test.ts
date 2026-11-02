import React, { lazy } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MemoryRouter, Route, Routes } from "react-router";
import { CalendarDays } from "lucide-react";

import {
  bbffFeatureRoutePaths,
  bbffFeatureSettingsTabs,
  bbffSidebarFeatures,
  findBbffFeatureForPath,
  listBbffFeatures,
  replaceBbffFeaturesForTests,
  type BbffFeatureDescriptor,
} from "../src/react-app/shell/bbff-features";
import { buildCommandPaletteCoreActions } from "../src/react-app/shell/command-palette";
import { buildCommandPaletteSettingsItems } from "../src/react-app/shell/command-palette-settings";
import { parseSettingsPath } from "../src/react-app/shell/settings-route";
import {
  getSettingsTabDescription,
  getSettingsTabIcon,
  getSettingsTabLabel,
  useSettingsNavGroups,
  type SettingsNavGroups,
} from "../src/react-app/domains/settings/shell/settings-page";
import { DesktopConfigProvider } from "../src/react-app/domains/cloud/desktop-config-provider";
import { DenAuthProvider } from "../src/react-app/domains/cloud/den-auth-provider";
import { PlatformProvider } from "../src/react-app/kernel/platform";

const originalWindow = globalThis.window;

function stubBuild(bbff: boolean) {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: {
      ...((originalWindow as object) || {}),
      __HARNESS_ELECTRON__: {
        meta: {
          distribution: {
            flavor: "enterprise",
            appName: "BBFF Desktop",
            requireSignin: true,
            requireActivation: false,
            supabaseUrl: bbff ? "https://fake-project.supabase.test" : "",
            supabaseAnonKey: bbff ? "fake-anon-key" : "",
          },
        },
      },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, length: 0, key: () => null },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      matchMedia: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }),
    },
  });
}

function fakeFeature(overrides?: Partial<BbffFeatureDescriptor>): BbffFeatureDescriptor {
  return {
    id: "test-feature",
    titleKey: "bbff_feature.test.title",
    path: "/test-feature",
    icon: CalendarDays,
    sidebar: "primary",
    component: lazy(async () => ({ default: () => React.createElement("div", null, "test page") })),
    settingsSection: {
      id: "bbff-test-feature",
      titleKey: "bbff_feature.test.settings_title",
      descriptionKey: "bbff_feature.test.settings_description",
      component: lazy(async () => ({ default: () => React.createElement("div", null, "test settings") })),
    },
    ...overrides,
  };
}

function navGroups(): SettingsNavGroups {
  let groups: SettingsNavGroups | null = null;
  function Probe() {
    groups = useSettingsNavGroups(false);
    return null;
  }
  renderToStaticMarkup(
    React.createElement(
      DenAuthProvider,
      null,
      React.createElement(
        DesktopConfigProvider,
        null,
        React.createElement(
          PlatformProvider,
          { value: { platform: "desktop", capabilities: { autoUpdate: false }, openLink: () => {} } as any },
          React.createElement(Probe),
        ),
      ),
    ),
  );
  if (!groups) throw new Error("settings nav groups were not rendered");
  return groups;
}

function routedTo(pathname: string): string {
  return renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: [pathname] },
      React.createElement(
        Routes,
        null,
        ...bbffFeatureRoutePaths().map((path) =>
          React.createElement(Route, { key: path, path, element: React.createElement("span", null, "feature") }),
        ),
        React.createElement(Route, { key: "*", path: "*", element: React.createElement("span", null, "fallback") }),
      ),
    ),
  );
}

function paletteItems(onOpenRoute = (_path: string) => {}, onOpenSettings = (_route?: string) => {}) {
  return {
    core: buildCommandPaletteCoreActions({ onClose: () => {}, onOpenSettings, onOpenRoute }),
    settings: buildCommandPaletteSettingsItems({
      developerMode: false,
      capabilities: { autoUpdate: false },
      onOpenSettings: (route) => onOpenSettings(route),
      onOpenExtensions: () => {},
    }),
  };
}

let restoreRegistry: (() => void) | null = null;

afterEach(() => {
  restoreRegistry?.();
  restoreRegistry = null;
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: originalWindow });
});

function expectNothingRegistered() {
  expect(bbffSidebarFeatures()).toEqual([]);
  expect(bbffFeatureRoutePaths()).toEqual([]);
  expect(bbffFeatureSettingsTabs()).toEqual([]);
  expect(findBbffFeatureForPath("/test-feature")).toBeNull();
  expect(navGroups().bbff).toEqual([]);
  expect(parseSettingsPath("/settings/bbff-test-feature")).toEqual({ tab: "general", redirectPath: "general" });
  const { core, settings } = paletteItems();
  expect(core.some((item) => item.id.startsWith("bbff-feature:"))).toBe(false);
  expect(settings.some((item) => item.id.startsWith("settings:bbff-"))).toBe(false);
  expect(routedTo("/test-feature")).toContain("fallback");
}

describe("BBFF feature registry", () => {
  test("ships the BBFFs (personas), reminders, calendar and calls features and the settings-only phone section; an empty registry changes nothing in a BBFF build", () => {
    stubBuild(true);
    expect(listBbffFeatures().map((feature) => [feature.id, "path" in feature ? feature.path : undefined, feature.titleKey])).toEqual([
      ["personas", "/personas", "bbff_feature.personas.title"],
      ["reminders", "/reminders", "bbff_feature.reminders.title"],
      ["calendar", "/calendar", "bbff_feature.calendar.title"],
      ["calls", "/calls", "bbff_feature.calls.title"],
      ["phone", undefined, "bbff_feature.phone.title"],
    ]);
    restoreRegistry = replaceBbffFeaturesForTests([]);
    expectNothingRegistered();
  });

  test("a registered feature appears in the sidebar, routes, settings nav and command palette", () => {
    stubBuild(true);
    const feature = fakeFeature();
    restoreRegistry = replaceBbffFeaturesForTests([feature]);

    expect(bbffSidebarFeatures()).toEqual([feature]);

    expect(bbffFeatureRoutePaths()).toEqual(["/test-feature/*"]);
    expect(routedTo("/test-feature")).toContain("feature");
    expect(routedTo("/test-feature/sub/page")).toContain("feature");
    expect(routedTo("/test-featurex")).toContain("fallback");
    expect(findBbffFeatureForPath("/test-feature/sub")).toBe(feature);
    expect(findBbffFeatureForPath("/test-featurex")).toBeNull();

    expect(navGroups().bbff).toEqual(["bbff-test-feature"]);
    expect(getSettingsTabLabel("bbff-test-feature")).toBe("bbff_feature.test.settings_title");
    expect(getSettingsTabDescription("bbff-test-feature")).toBe("bbff_feature.test.settings_description");
    expect(getSettingsTabIcon("bbff-test-feature")).toBe(CalendarDays);
    expect(parseSettingsPath("/settings/bbff-test-feature")).toEqual({ tab: "bbff-test-feature", redirectPath: null });
    expect(parseSettingsPath("/workspace/ws_1/settings/bbff-test-feature")).toEqual({ tab: "bbff-test-feature", redirectPath: null });

    const opened: string[] = [];
    const settingsOpened: string[] = [];
    const { core, settings } = paletteItems((path) => opened.push(path), (route) => settingsOpened.push(route ?? ""));
    const open = core.find((item) => item.id === "bbff-feature:test-feature");
    expect(open?.title).toBe("bbff_feature.test.title");
    open?.action();
    expect(opened).toEqual(["/test-feature"]);
    const settingsItem = settings.find((item) => item.id === "settings:bbff-test-feature");
    expect(settingsItem?.title).toBe("bbff_feature.test.settings_title");
    settingsItem?.action();
    expect(settingsOpened).toEqual(["/settings/bbff-test-feature"]);
  });

  test("a feature whose enabled() is false (or throws) appears nowhere", () => {
    stubBuild(true);
    restoreRegistry = replaceBbffFeaturesForTests([
      fakeFeature({ enabled: () => false }),
      fakeFeature({
        id: "broken",
        enabled: () => {
          throw new Error("bug");
        },
      }),
    ]);
    expectNothingRegistered();
  });

  test("outside a BBFF build no feature appears, even if enabled() says yes", () => {
    stubBuild(false);
    restoreRegistry = replaceBbffFeaturesForTests([fakeFeature({ enabled: () => true })]);
    expectNothingRegistered();
  });

  test("the shell components read the registry (no feature passed by prop)", () => {
    const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
    expect(read("../src/react-app/domains/session/sidebar/app-sidebar.tsx")).toContain("{bbffSidebarFeatures().map((feature) => (");
    expect(read("../src/react-app/shell/app-root.tsx")).toContain("{bbffFeatureRoutePaths().map((path) => (");
    const sessionRoute = read("../src/react-app/shell/session-route.tsx");
    expect(sessionRoute).toContain("findBbffFeatureForPath(location.pathname)");
    expect(sessionRoute).toContain("<bbffFeature.component />");
    expect(sessionRoute).toContain("onOpenRoute={(path) => navigate(path)}");
    expect(read("../src/react-app/shell/settings-route.tsx")).toContain("onOpenRoute={(path) => navigate(path)}");
  });
});
