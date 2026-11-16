import React, { lazy } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MemoryRouter, Route, Routes } from "react-router";
import { CalendarDays, MapPin } from "lucide-react";

import {
  bbffFeatureRoutePaths,
  bbffFeatureSettingsTabs,
  bbffSidebarFeatures,
  enabledBbffFeatures,
  findBbffFeatureForPath,
  findBbffFeatureSettings,
  listBbffFeatures,
  replaceBbffFeaturesForTests,
  type BbffFeatureDescriptor,
  type BbffSettingsOnlyFeature,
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

function fakeSettingsOnly(overrides?: Partial<BbffSettingsOnlyFeature>): BbffSettingsOnlyFeature {
  return {
    id: "test-settings",
    titleKey: "bbff_feature.testsettings.title",
    icon: CalendarDays,
    sidebar: "none",
    settingsSection: {
      id: "bbff-test-settings",
      titleKey: "bbff_feature.testsettings.settings_title",
      descriptionKey: "bbff_feature.testsettings.settings_description",
      component: lazy(async () => ({ default: () => React.createElement("div", null, "test settings only") })),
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

function expectNoSettingsOnly() {
  expect(bbffSidebarFeatures()).toEqual([]);
  expect(bbffFeatureRoutePaths()).toEqual([]);
  expect(enabledBbffFeatures()).toEqual([]);
  expect(bbffFeatureSettingsTabs()).toEqual([]);
  expect(findBbffFeatureSettings("bbff-test-settings")).toBeNull();
  expect(navGroups().bbff).toEqual([]);
  expect(parseSettingsPath("/settings/bbff-test-settings")).toEqual({ tab: "general", redirectPath: "general" });
  expect(paletteItems().settings.some((item) => item.id.startsWith("settings:bbff-"))).toBe(false);
}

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
  test("ships the BBFFs (personas), scheduled (with reminders inside), calendar and calls features and the settings-only location, phone and connected-services sections; an empty registry changes nothing in a BBFF build", () => {
    stubBuild(true);
    expect(listBbffFeatures().map((feature) => [feature.id, "path" in feature ? feature.path : undefined, feature.titleKey])).toEqual([
      ["personas", "/personas", "bbff_feature.personas.title"],
      ["scheduled", "/scheduled", "bbff_feature.scheduled.title"],
      ["calendar", "/calendar", "bbff_feature.calendar.title"],
      ["calls", "/calls", "bbff_feature.calls.title"],
      ["location", undefined, "bbff_feature.location.title"],
      ["phone", undefined, "bbff_feature.phone.title"],
      ["connected-services", undefined, "bbff_feature.connected_services.title"],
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

  test("a settings-only feature gets a settings section and nothing else: no sidebar entry, route, path match or palette action", () => {
    stubBuild(true);
    const page = fakeFeature({ settingsSection: undefined });
    const only = fakeSettingsOnly();
    restoreRegistry = replaceBbffFeaturesForTests([only, page]);

    // Page lists see only the page feature.
    expect(bbffSidebarFeatures()).toEqual([page]);
    expect(enabledBbffFeatures()).toEqual([page]);
    expect(bbffFeatureRoutePaths()).toEqual(["/test-feature/*"]);
    expect(findBbffFeatureForPath("/test-feature")).toBe(page);
    expect(findBbffFeatureForPath("/test-settings")).toBeNull();
    expect(findBbffFeatureForPath("/undefined")).toBeNull();
    expect(findBbffFeatureForPath("/")).toBeNull();
    expect(routedTo("/test-settings")).toContain("fallback");
    expect(routedTo("/undefined/x")).toContain("fallback");

    // The settings section is registered like any other.
    expect(bbffFeatureSettingsTabs()).toEqual(["bbff-test-settings"]);
    expect(findBbffFeatureSettings("bbff-test-settings")?.feature).toBe(only);
    expect(navGroups().bbff).toEqual(["bbff-test-settings"]);
    expect(getSettingsTabLabel("bbff-test-settings")).toBe("bbff_feature.testsettings.settings_title");
    expect(getSettingsTabDescription("bbff-test-settings")).toBe("bbff_feature.testsettings.settings_description");
    expect(getSettingsTabIcon("bbff-test-settings")).toBe(CalendarDays);
    expect(parseSettingsPath("/settings/bbff-test-settings")).toEqual({ tab: "bbff-test-settings", redirectPath: null });

    // The palette has the settings item but no page action (there is no page to open).
    const opened: string[] = [];
    const settingsOpened: string[] = [];
    const { core, settings } = paletteItems((path) => opened.push(path), (route) => settingsOpened.push(route ?? ""));
    expect(core.filter((item) => item.id.startsWith("bbff-feature:")).map((item) => item.id)).toEqual(["bbff-feature:test-feature"]);
    settings.find((item) => item.id === "settings:bbff-test-settings")?.action();
    expect(settingsOpened).toEqual(["/settings/bbff-test-settings"]);
    expect(opened).toEqual([]);
  });

  test("a settings-only feature alone adds nothing outside Settings, and enabled() / non-BBFF builds hide it completely", () => {
    stubBuild(true);
    restoreRegistry = replaceBbffFeaturesForTests([fakeSettingsOnly()]);
    expect(bbffSidebarFeatures()).toEqual([]);
    expect(bbffFeatureRoutePaths()).toEqual([]);
    expect(enabledBbffFeatures()).toEqual([]);
    expect(paletteItems().core.some((item) => item.id.startsWith("bbff-feature:"))).toBe(false);
    expect(bbffFeatureSettingsTabs()).toEqual(["bbff-test-settings"]);
    restoreRegistry();

    const broken = fakeSettingsOnly({
      enabled: () => {
        throw new Error("bug");
      },
    });
    for (const hidden of [fakeSettingsOnly({ enabled: () => false }), broken]) {
      restoreRegistry = replaceBbffFeaturesForTests([hidden]);
      expectNoSettingsOnly();
      restoreRegistry();
    }

    stubBuild(false);
    restoreRegistry = replaceBbffFeaturesForTests([fakeSettingsOnly({ enabled: () => true })]);
    expectNoSettingsOnly();
  });

  test("the shipped Location section: in the settings lists of a BBFF build, absent from every other list, and absent outside BBFF builds", () => {
    stubBuild(true);
    expect(bbffFeatureSettingsTabs()).toContain("bbff-location");
    expect(navGroups().bbff).toContain("bbff-location");
    expect(getSettingsTabLabel("bbff-location")).toBe("Location");
    expect(getSettingsTabIcon("bbff-location")).toBe(MapPin);
    expect(parseSettingsPath("/settings/bbff-location")).toEqual({ tab: "bbff-location", redirectPath: null });
    expect(paletteItems().settings.some((item) => item.id === "settings:bbff-location")).toBe(true);
    expect(findBbffFeatureSettings("bbff-location")?.feature.id).toBe("location");
    expect(bbffSidebarFeatures().map((feature) => feature.id)).not.toContain("location");
    expect(enabledBbffFeatures().map((feature) => feature.id)).not.toContain("location");
    expect(bbffFeatureRoutePaths().some((path) => path.includes("location"))).toBe(false);
    expect(findBbffFeatureForPath("/location")).toBeNull();
    expect(paletteItems().core.some((item) => item.id === "bbff-feature:location")).toBe(false);

    stubBuild(false);
    expect(bbffFeatureSettingsTabs()).toEqual([]);
    expect(navGroups().bbff).toEqual([]);
    expect(findBbffFeatureSettings("bbff-location")).toBeNull();
    expect(parseSettingsPath("/settings/bbff-location")).toEqual({ tab: "general", redirectPath: "general" });
    expect(paletteItems().settings.some((item) => item.id.startsWith("settings:bbff-"))).toBe(false);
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
