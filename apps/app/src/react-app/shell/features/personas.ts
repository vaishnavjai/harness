import { lazy } from "react";
import { Bot } from "lucide-react";
import type { BbffFeatureDescriptor } from "../bbff-features";

export const personasFeature: BbffFeatureDescriptor = {
  id: "personas",
  titleKey: "bbff_feature.personas.title",
  path: "/personas",
  icon: Bot,
  sidebar: "primary",
  component: lazy(() => import("../../domains/bbff-personas/bbff-personas-page")),
};
