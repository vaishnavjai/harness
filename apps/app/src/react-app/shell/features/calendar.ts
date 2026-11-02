import { lazy } from "react";
import { CalendarDays } from "lucide-react";
import type { BbffFeatureDescriptor } from "../bbff-features";

export const calendarFeature: BbffFeatureDescriptor = {
  id: "calendar",
  titleKey: "bbff_feature.calendar.title",
  path: "/calendar",
  icon: CalendarDays,
  sidebar: "primary",
  component: lazy(() => import("../../domains/calendar/calendar-page")),
};
