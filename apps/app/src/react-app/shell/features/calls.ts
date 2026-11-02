import { lazy } from "react";
import { Phone } from "lucide-react";
import type { BbffFeatureDescriptor } from "../bbff-features";

export const callsFeature: BbffFeatureDescriptor = {
  id: "calls",
  titleKey: "bbff_feature.calls.title",
  path: "/calls",
  icon: Phone,
  sidebar: "primary",
  component: lazy(() => import("../../domains/calls/bbff-calls-page")),
};
