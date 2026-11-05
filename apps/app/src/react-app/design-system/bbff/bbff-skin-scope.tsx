/** @jsxImportSource react */
import type { HTMLAttributes, ReactNode } from "react";

export function BbffSkinScope({ className = "", children, ...props }: HTMLAttributes<HTMLDivElement> & { children?: ReactNode }) {
  return <div {...props} data-bbff-skin="dark" data-theme="dark" className={`min-h-full bg-[var(--bbff-bg)] text-foreground ${className}`}>{children}</div>;
}
