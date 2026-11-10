import { lazy } from "react";
import { CalendarClock } from "lucide-react";
import type { BbffFeatureDescriptor } from "../bbff-features";

/** Takes the Reminders slot; reminders live in a tab of this page. */
export const scheduledFeature: BbffFeatureDescriptor = {
  id: "scheduled",
  titleKey: "bbff_feature.scheduled.title",
  path: "/scheduled",
  icon: CalendarClock,
  sidebar: "primary",
  redirects: { "/reminders": "/scheduled/reminders" },
  component: lazy(() => import("../../domains/scheduled/scheduled-page")),
};
