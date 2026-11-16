import { lazy } from "react";
import { Plug } from "lucide-react";
import type { BbffSettingsOnlyFeature } from "../bbff-features";

export const connectedServicesFeature: BbffSettingsOnlyFeature = {
  id: "connected-services",
  titleKey: "bbff_feature.connected_services.title",
  icon: Plug,
  sidebar: "none",
  settingsSection: {
    id: "bbff-connected-services",
    titleKey: "bbff_feature.connected_services.title",
    descriptionKey: "bbff_feature.connected_services.settings_description",
    component: lazy(() => import("../../domains/connections/connected-services-settings")),
  },
};
