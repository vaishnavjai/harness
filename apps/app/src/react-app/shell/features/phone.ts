import { lazy } from "react";
import { PhoneCall } from "lucide-react";
import type { BbffSettingsOnlyFeature } from "../bbff-features";

export const phoneFeature: BbffSettingsOnlyFeature = {
  id: "phone",
  titleKey: "bbff_feature.phone.title",
  icon: PhoneCall,
  sidebar: "none",
  settingsSection: {
    id: "bbff-phone",
    titleKey: "bbff_feature.phone.title",
    descriptionKey: "bbff_feature.phone.settings_description",
    component: lazy(() => import("../../domains/bbff-phone/bbff-phone-settings")),
  },
};
