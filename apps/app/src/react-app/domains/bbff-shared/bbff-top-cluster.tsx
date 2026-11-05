/** @jsxImportSource react */
import type { ReactNode } from "react";

export function BbffTopCluster({ children }: { children: ReactNode }) {
  return <div className="pointer-events-none absolute right-4 top-4 z-20 flex max-w-[calc(100%-2rem)] flex-wrap items-center justify-end gap-2 sm:right-6 sm:top-6"><div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">{children}</div></div>;
}
