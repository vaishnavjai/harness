/** @jsxImportSource react */
import { useRef, type KeyboardEvent } from "react";
import { motion } from "motion/react";
import type { LucideIcon } from "lucide-react";
import { bbffMotion } from "./motion";

type Option<T extends string> = { value: T; label: string; icon?: LucideIcon; testId?: string };
type Props<T extends string> = { options: Option<T>[]; value: T; onChange: (value: T) => void; ariaLabel: string; disabled?: boolean };
export function SegmentedToggle<T extends string>({ options, value, onChange, ariaLabel, disabled = false }: Props<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (index: number) => { const option = options[index]; if (option) { onChange(option.value); refs.current[index]?.focus(); } };
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let target: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") target = (index + 1) % options.length;
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") target = (index - 1 + options.length) % options.length;
    if (event.key === "Home") target = 0;
    if (event.key === "End") target = options.length - 1;
    if (target !== undefined) { event.preventDefault(); move(target); }
  };
  return <div role="radiogroup" aria-label={ariaLabel} className="inline-flex items-center gap-1 rounded-full border border-[var(--bbff-border)] bg-[var(--bbff-surface)] p-1">
    {options.map((option, index) => { const selected = option.value === value; const Icon = option.icon; return <motion.button key={option.value} ref={(node) => { refs.current[index] = node; }} whileTap={disabled ? undefined : { scale: 0.97, transition: { duration: bbffMotion.duration.instant } }} type="button" role="radio" aria-checked={selected} tabIndex={selected ? 0 : -1} data-testid={option.testId} disabled={disabled} onClick={() => onChange(option.value)} onKeyDown={(event) => keyDown(event, index)} className={`relative inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm transition-colors duration-(--bbff-duration-fast) ease-(--bbff-ease-standard) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)] disabled:cursor-not-allowed disabled:opacity-60 ${selected ? "text-[var(--bbff-text)]" : "text-[var(--bbff-text-muted)]"}`}>
      {selected && <motion.span layoutId="bbff-toggle-indicator" data-bbff-toggle-indicator="" transition={bbffMotion.spring.ui} style={{ borderRadius: 9999 }} className="absolute inset-0 border border-[var(--bbff-border-strong)] bg-[var(--bbff-surface-strong)]" />}
      <span className="relative inline-flex items-center gap-2">{Icon && <Icon aria-hidden="true" size={16} strokeWidth={1.75} />}{option.label}</span>
    </motion.button>; })}
  </div>;
}
