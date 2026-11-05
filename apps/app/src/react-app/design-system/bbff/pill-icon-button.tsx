/** @jsxImportSource react */
import type { ButtonHTMLAttributes } from "react";
import type { LucideIcon } from "lucide-react";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label" | "title"> & {
  icon: LucideIcon; label: string; current?: boolean; pressed?: boolean; size?: "md" | "lg";
};
export function PillIconButton({ icon: Icon, label, current, pressed, size = "md", className = "", ...props }: Props) {
  return <button {...props} type={props.type ?? "button"} aria-label={label} title={label} aria-current={current ? "page" : undefined} aria-pressed={pressed} className={`inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--bbff-border)] text-[var(--bbff-text-muted)] transition-colors hover:text-[var(--bbff-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)] aria-[current=page]:border-[var(--bbff-border-strong)] aria-[current=page]:bg-[var(--bbff-surface-strong)] aria-[current=page]:text-[var(--bbff-text)] disabled:opacity-40 ${size === "lg" ? "size-12" : "size-10"} ${className}`}><Icon aria-hidden="true" size={20} /></button>;
}
