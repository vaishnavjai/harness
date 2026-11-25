/** @jsxImportSource react */
import type { ComponentPropsWithoutRef, ElementType, ReactNode } from "react";

type Props = ComponentPropsWithoutRef<"div"> & { as?: ElementType; strong?: boolean; children?: ReactNode };
export function GlassSurface({ as: Component = "div", strong = false, className = "", children, ...props }: Props) {
  return <Component {...props} data-bbff-glass="" className={`rounded-full border border-[var(--bbff-border)] ${strong ? "bg-[var(--bbff-surface-strong)]" : "bg-[var(--bbff-surface)]"} shadow-[0_8px_32px_rgba(0,0,0,0.24)] backdrop-blur-xl ${className}`}>{children}</Component>;
}
