/** @jsxImportSource react */
import type { ReactNode } from "react";
import { motion } from "motion/react";
import { BBFF_TOP_CLUSTER_OFFSET, enterProps, useBbffReducedMotion } from "@/react-app/design-system/bbff";

export function BbffTopCluster({ children }: { children: ReactNode }) {
  const enter = enterProps({ duration: "fast", delay: 0.16 }, useBbffReducedMotion());
  return <motion.div {...enter} data-bbff-top-cluster className={`pointer-events-none absolute right-16 ${BBFF_TOP_CLUSTER_OFFSET} z-20 flex max-w-[calc(100%-6rem)] flex-wrap items-center justify-end gap-2`}><div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">{children}</div></motion.div>;
}
