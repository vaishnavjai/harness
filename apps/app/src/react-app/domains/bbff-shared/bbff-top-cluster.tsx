/** @jsxImportSource react */
import type { ReactNode } from "react";
import { BBFF_TOP_CLUSTER_OFFSET } from "@/react-app/design-system/bbff";

export function BbffTopCluster({ children }: { children: ReactNode }) {
  return <div data-bbff-top-cluster className={`pointer-events-none absolute right-16 ${BBFF_TOP_CLUSTER_OFFSET} z-20 flex max-w-[calc(100%-6rem)] flex-wrap items-center justify-end gap-2`}><div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">{children}</div></div>;
}
