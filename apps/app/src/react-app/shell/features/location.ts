import { lazy } from "react";
import { MapPin } from "lucide-react";
import type { BbffSettingsOnlyFeature } from "../bbff-features";

export const locationFeature: BbffSettingsOnlyFeature = {
  id: "location",
  titleKey: "bbff_feature.location.title",
  icon: MapPin,
  sidebar: "none",
  settingsSection: {
    id: "bbff-location",
    titleKey: "bbff_feature.location.title",
    descriptionKey: "bbff_feature.location.settings_description",
    component: lazy(() => import("../../domains/bbff-location/bbff-location-settings")),
  },
};
