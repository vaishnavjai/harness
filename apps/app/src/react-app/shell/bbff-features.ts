// Registry of BBFF cloud features. Adding a feature takes:
//   1. a descriptor file `apps/app/src/react-app/shell/features/<id>.ts` exporting a
//      `BbffFeatureDescriptor` (its page and settings section as `React.lazy` components),
//   2. ONE import line and ONE list line below (each directly above its END marker),
//   3. ONE block of English strings in `apps/app/src/i18n/locales/en.ts` (marked region).
// The sidebar entry, the route, the optional settings section and the command-palette
// entry then all appear, in BBFF builds only.
// A feature that lives only in Settings is a `BbffSettingsOnlyFeature` (`sidebar: "none"`, no
// `path`, no `component`): it gets the settings section and nothing else.

import type { ComponentType, LazyExoticComponent } from "react";
import type { LucideIcon } from "lucide-react";

import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import type { BbffFeatureSettingsTab } from "@/app/types";

export type BbffFeatureSettingsSection = {
  /** Settings tab id and deep link `/settings/<id>`. Starts with `bbff-` so it can never clash with a built-in tab. */
  id: BbffFeatureSettingsTab;
  titleKey: string;
  descriptionKey: string;
  component: LazyExoticComponent<ComponentType>;
};

export type BbffFeatureDescriptor = {
  id: string;
  /** i18n key of the sidebar, page and command-palette title. */
  titleKey: string;
  /** Route of the page, e.g. `/calendar`; sub-paths (`/calendar/...`) render the same page. */
  path: `/${string}`;
  icon: LucideIcon;
  /** Sidebar placement: `primary` = the destination list next to BBFF Chat. */
  sidebar: "primary";
  component: LazyExoticComponent<ComponentType>;
  settingsSection?: BbffFeatureSettingsSection;
  /** Optional extra gate. Features never appear outside BBFF builds, whatever this returns. */
  enabled?: () => boolean;
  /** Old paths that now live inside this feature: `{ "/old": "/feature/sub" }`. */
  redirects?: Record<`/${string}`, `/${string}`>;
};

/** A feature that exists only as a settings section: no sidebar entry, no route, no command-palette entry. */
export type BbffSettingsOnlyFeature = {
  id: string;
  titleKey: string;
  /** Icon of the settings tab. */
  icon: LucideIcon;
  sidebar: "none";
  path?: undefined;
  component?: undefined;
  settingsSection: BbffFeatureSettingsSection;
  enabled?: () => boolean;
};

/** Everything the registry can hold. */
export type BbffRegistryEntry = BbffFeatureDescriptor | BbffSettingsOnlyFeature;

// ---- BBFF feature imports: add one line per feature directly above this END marker ----
import { personasFeature } from "./features/personas";
import { scheduledFeature } from "./features/scheduled";
import { calendarFeature } from "./features/calendar";
import { callsFeature } from "./features/calls";
import { locationFeature } from "./features/location";
import { phoneFeature } from "./features/phone";
import { connectedServicesFeature } from "./features/connected-services";
// ---- BBFF feature imports: END ----

const SHIPPED_FEATURES: readonly BbffRegistryEntry[] = [

  // ---- BBFF feature list: add `<feature>,` plus a blank line directly above this END marker ----
  personasFeature,
  scheduledFeature,

  calendarFeature,
  callsFeature,

  locationFeature,
  phoneFeature,

  connectedServicesFeature,

  // ---- BBFF feature list: END ----
];

let registry: readonly BbffRegistryEntry[] = SHIPPED_FEATURES;

/** Test seam: swaps the registry list and returns a function that restores it. */
export function replaceBbffFeaturesForTests(features: readonly BbffRegistryEntry[]): () => void {
  const previous = registry;
  registry = features;
  return () => {
    registry = previous;
  };
}

export function listBbffFeatures(): readonly BbffRegistryEntry[] {
  return registry;
}

/** Every entry visible right now (page or settings-only): BBFF build AND the descriptor's own `enabled()`. */
function visibleBbffFeatures(): BbffRegistryEntry[] {
  if (!isBbffManagedBuild()) return [];
  return registry.filter((feature) => {
    try {
      return feature.enabled ? feature.enabled() : true;
    } catch {
      return false;
    }
  });
}

/** Page features visible right now. Settings-only features are left out: they have no route or palette entry. */
export function enabledBbffFeatures(): BbffFeatureDescriptor[] {
  return visibleBbffFeatures().filter((feature): feature is BbffFeatureDescriptor => feature.sidebar !== "none");
}

export function bbffSidebarFeatures(): BbffFeatureDescriptor[] {
  return enabledBbffFeatures().filter((feature) => feature.sidebar === "primary");
}

/** Route patterns for `app-root.tsx`; each renders inside the same shell as BBFF Chat. */
export function bbffFeatureRoutePaths(): string[] {
  return enabledBbffFeatures().map((feature) => `${feature.path}/*`);
}

/** Redirects for `app-root.tsx`, rendered before the feature routes. */
export function bbffFeatureRedirects(): Array<{ from: string; to: string }> {
  return enabledBbffFeatures().flatMap((feature) => Object.entries(feature.redirects ?? {}).map(([from, to]) => ({ from, to })));
}

export function isBbffFeaturePathActive(feature: Pick<BbffFeatureDescriptor, "path">, pathname: string): boolean {
  return pathname === feature.path || pathname.startsWith(`${feature.path}/`);
}

export function findBbffFeatureForPath(pathname: string): BbffFeatureDescriptor | null {
  return enabledBbffFeatures().find((feature) => isBbffFeaturePathActive(feature, pathname)) ?? null;
}

export function bbffFeatureSettingsTabs(): BbffFeatureSettingsTab[] {
  return visibleBbffFeatures().flatMap((feature) => (feature.settingsSection ? [feature.settingsSection.id] : []));
}

export function findBbffFeatureSettings(
  tab: string,
): { feature: BbffRegistryEntry; section: BbffFeatureSettingsSection } | null {
  for (const feature of visibleBbffFeatures()) {
    if (feature.settingsSection?.id === tab) return { feature, section: feature.settingsSection };
  }
  return null;
}
