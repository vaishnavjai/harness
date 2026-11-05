/** @jsxImportSource react */
import type { ElementType, ReactNode } from "react";
export function GradientHeadline({ as: Component = "h1", className = "", children }: { as?: ElementType; className?: string; children?: ReactNode }) {
  return <Component className={`text-balance bg-gradient-to-r from-[#ececf6] to-[#8d8d9b] bg-clip-text text-[clamp(2.25rem,5vw,4.5rem)] font-light leading-tight tracking-[-0.045em] text-transparent [filter:drop-shadow(0_0_20px_rgba(180,180,255,0.12))] selection:bg-white/30 ${className}`}>{children}</Component>;
}
