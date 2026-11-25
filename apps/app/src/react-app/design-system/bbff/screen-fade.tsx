/** @jsxImportSource react */
import type { ReactNode } from "react";
import { motion } from "motion/react";
import { enterProps, useBbffReducedMotion } from "./motion";

export function BbffScreenFade({ screen, enabled, className, children }: { screen: string; enabled: boolean; className?: string; children?: ReactNode }) {
  const enter = enterProps({ duration: "base", ease: "standard" }, useBbffReducedMotion());
  return enabled ? <motion.div key={screen} {...enter} data-bbff-screen={screen} className={className}>{children}</motion.div> : <div className={className}>{children}</div>;
}
