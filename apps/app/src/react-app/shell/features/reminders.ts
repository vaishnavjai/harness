import { lazy } from "react";
import { Bell } from "lucide-react";
import type { BbffFeatureDescriptor } from "../bbff-features";

export const remindersFeature: BbffFeatureDescriptor = {
  id: "reminders",
  titleKey: "bbff_feature.reminders.title",
  path: "/reminders",
  icon: Bell,
  sidebar: "primary",
  component: lazy(() => import("../../domains/reminders/bbff-reminders-page")),
};
