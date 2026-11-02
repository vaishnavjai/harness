import React, { lazy } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "bun:test";
import { MemoryRouter, Route, Routes } from "react-router";
import { CalendarDays, PhoneCall } from "lucide-react";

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
import { t } from "../src/i18n";

// The Phone calls section is the first settings-only feature on this branch (`sidebar: "none"`). These tests
// walk the real settings navigation, deep-link parser and command palette; only the build flavour is stubbed.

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

const page: BbffFeatureDescriptor = {
  id: "page-feature",
  titleKey: "bbff_feature.pagefeature.title",
  path: "/page-feature",
  icon: CalendarDays,
  sidebar: "primary",
  component: lazy(async () => ({ default: () => React.createElement("div", null, "page") })),
};

function settingsOnlyEntry(overrides?: Partial<BbffSettingsOnlyFeature>): BbffSettingsOnlyFeature {
  return {
    id: "only-settings",
    titleKey: "bbff_feature.onlysettings.title",
    icon: CalendarDays,
    sidebar: "none",
    settingsSection: {
      id: "bbff-only-settings",
      titleKey: "bbff_feature.onlysettings.settings_title",
      descriptionKey: "bbff_feature.onlysettings.settings_description",
      component: lazy(async () => ({ default: () => React.createElement("div", null, "settings") })),
    },
    ...overrides,
  };
}

let restoreRegistry: (() => void) | null = null;

afterEach(() => {
  restoreRegistry?.();
  restoreRegistry = null;
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: originalWindow });
});

describe("the shipped Phone calls section", () => {
  test("in a BBFF build it is in the settings nav, labels, icon, deep link and palette; in no page list", () => {
    stubBuild(true);
    const phone = listBbffFeatures().find((feature) => feature.id === "phone");
    expect(phone?.sidebar).toBe("none");

    expect(bbffFeatureSettingsTabs()).toContain("bbff-phone");
    expect(navGroups().bbff).toContain("bbff-phone");
    expect(getSettingsTabLabel("bbff-phone")).toBe("Phone calls");
    expect(getSettingsTabDescription("bbff-phone")).toBe(t("bbff_feature.phone.settings_description"));
    expect(getSettingsTabIcon("bbff-phone")).toBe(PhoneCall);
    expect(parseSettingsPath("/settings/bbff-phone")).toEqual({ tab: "bbff-phone", redirectPath: null });
    expect(parseSettingsPath("/workspace/ws_1/settings/bbff-phone")).toEqual({ tab: "bbff-phone", redirectPath: null });
    expect(findBbffFeatureSettings("bbff-phone")?.feature).toBe(phone);

    const opened: string[] = [];
    const settingsOpened: string[] = [];
    const { core, settings } = paletteItems((path) => opened.push(path), (route) => settingsOpened.push(route ?? ""));
    const item = settings.find((entry) => entry.id === "settings:bbff-phone");
    expect(item?.title).toBe("Phone calls");
    item?.action();
    expect(settingsOpened).toEqual(["/settings/bbff-phone"]);
    expect(core.some((entry) => entry.id === "bbff-feature:phone")).toBe(false);
    expect(opened).toEqual([]);

    expect(bbffSidebarFeatures().map((feature) => feature.id)).not.toContain("phone");
    expect(enabledBbffFeatures().map((feature) => feature.id)).not.toContain("phone");
    expect(bbffFeatureRoutePaths().some((path) => path.includes("phone"))).toBe(false);
    for (const path of ["/phone", "/undefined", "/"]) {
      expect(findBbffFeatureForPath(path)).toBeNull();
      expect(routedTo(path)).toContain("fallback");
    }
  });

  test("outside a BBFF build (isBbffManagedBuild() false) it is in no settings list and its deep link falls back to General", () => {
    stubBuild(false);
    expect(bbffFeatureSettingsTabs()).toEqual([]);
    expect(bbffFeatureSettingsTabs()).not.toContain("bbff-phone");
    expect(navGroups().bbff).toEqual([]);
    expect(findBbffFeatureSettings("bbff-phone")).toBeNull();
    expect(parseSettingsPath("/settings/bbff-phone")).toEqual({ tab: "general", redirectPath: "general" });
    expect(paletteItems().settings.some((item) => item.id.startsWith("settings:bbff-"))).toBe(false);
    expect(paletteItems().core.some((item) => item.id.startsWith("bbff-feature:"))).toBe(false);
    expect(bbffSidebarFeatures()).toEqual([]);
    expect(enabledBbffFeatures()).toEqual([]);
  });
});

describe("settings-only registry entries", () => {
  test("a settings-only entry gets a settings section and nothing else, next to a page feature", () => {
    stubBuild(true);
    const only = settingsOnlyEntry();
    restoreRegistry = replaceBbffFeaturesForTests([only, page]);

    expect(bbffSidebarFeatures()).toEqual([page]);
    expect(enabledBbffFeatures()).toEqual([page]);
    expect(bbffFeatureRoutePaths()).toEqual(["/page-feature/*"]);
    expect(findBbffFeatureForPath("/page-feature")).toBe(page);
    for (const path of ["/only-settings", "/undefined", "/undefined/x", "/"]) {
      expect(findBbffFeatureForPath(path)).toBeNull();
      expect(routedTo(path)).toContain("fallback");
    }

    expect(bbffFeatureSettingsTabs()).toEqual(["bbff-only-settings"]);
    expect(findBbffFeatureSettings("bbff-only-settings")?.feature).toBe(only);
    expect(navGroups().bbff).toEqual(["bbff-only-settings"]);
    expect(getSettingsTabLabel("bbff-only-settings")).toBe("bbff_feature.onlysettings.settings_title");
    expect(getSettingsTabIcon("bbff-only-settings")).toBe(CalendarDays);
    const { core, settings } = paletteItems();
    expect(core.filter((item) => item.id.startsWith("bbff-feature:")).map((item) => item.id)).toEqual(["bbff-feature:page-feature"]);
    expect(settings.some((item) => item.id === "settings:bbff-only-settings")).toBe(true);
  });

  test("enabled() false or throwing hides a settings-only entry everywhere", () => {
    stubBuild(true);
    for (const hidden of [
      settingsOnlyEntry({ enabled: () => false }),
      settingsOnlyEntry({
        enabled: () => {
          throw new Error("bug");
        },
      }),
    ]) {
      restoreRegistry = replaceBbffFeaturesForTests([hidden]);
      expect(bbffFeatureSettingsTabs()).toEqual([]);
      expect(findBbffFeatureSettings("bbff-only-settings")).toBeNull();
      expect(navGroups().bbff).toEqual([]);
      restoreRegistry();
      restoreRegistry = null;
    }
  });
});
