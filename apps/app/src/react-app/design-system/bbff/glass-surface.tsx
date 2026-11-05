/** @jsxImportSource react */
import type { ElementType, ReactNode } from "react";

type Props = { as?: ElementType; strong?: boolean; className?: string; children?: ReactNode };
export function GlassSurface({ as: Component = "div", strong = false, className = "", children }: Props) {
  return <Component className={`rounded-full border border-[var(--bbff-border)] bg-[var(--bbff-surface)] shadow-[0_8px_32px_rgba(0,0,0,0.24)] backdrop-blur-xl ${strong ? "bg-[var(--bbff-surface-strong)]" : ""} ${className}`}>{children}</Component>;
}
