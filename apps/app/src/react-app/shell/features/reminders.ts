import { lazy } from "react";
import { AlarmClock } from "lucide-react";
import type { BbffFeatureDescriptor } from "../bbff-features";

export const remindersFeature: BbffFeatureDescriptor = {
  id: "reminders",
  titleKey: "bbff_feature.reminders.title",
  path: "/reminders",
  icon: AlarmClock,
  sidebar: "primary",
  component: lazy(() => import("../../domains/reminders/bbff-reminders-page")),
};
