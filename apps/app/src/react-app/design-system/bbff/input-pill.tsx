/** @jsxImportSource react */
import { useLayoutEffect, useRef, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, Square } from "lucide-react";
import { bbffMotion, useBbffReducedMotion } from "./motion";

type Props = { value: string; onChange: (value: string) => void; onSubmit: () => void; placeholder: string; disabled?: boolean; sendDisabled?: boolean; leading?: ReactNode; sendLabel: string; busy?: boolean; onStop?: () => void; stopLabel?: string; ariaLabel: string; testId?: string; sendTestId?: string };
export function InputPill({ value, onChange, onSubmit, placeholder, disabled = false, sendDisabled = false, leading, sendLabel, busy = false, onStop, stopLabel, ariaLabel, testId, sendTestId }: Props) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const reduced = useBbffReducedMotion();
  useLayoutEffect(() => { const element = textarea.current; if (!element) return; const resize = () => { element.style.height = "auto"; element.style.height = `${Math.min(element.scrollHeight, 144)}px`; }; resize(); const observer = new ResizeObserver(resize); observer.observe(element.parentElement ?? element); return () => observer.disconnect(); }, [value]);
  const change = (event: ChangeEvent<HTMLTextAreaElement>) => onChange(event.currentTarget.value);
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing === true) return; event.preventDefault(); if (!disabled && value.trim()) onSubmit(); };
  const stopping = busy;
  const swap = reduced ? { opacity: 0 } : { opacity: 0, rotate: 90 };
  return <motion.div layout transition={bbffMotion.spring.ui} data-bbff-input-pill style={{ borderRadius: 32 }} className="flex min-h-16 items-end gap-3 border border-[var(--bbff-border-strong)] bg-[var(--bbff-surface)] p-2 shadow-[var(--bbff-glow)]">
    {leading && <motion.div layout="position" transition={bbffMotion.spring.ui} className="flex shrink-0 items-center self-center">{leading}</motion.div>}
    <textarea ref={textarea} rows={1} value={value} disabled={disabled} aria-label={ariaLabel} placeholder={placeholder} data-testid={testId} onChange={change} onKeyDown={keyDown} className="max-h-36 min-h-10 flex-1 resize-none self-center bg-transparent px-2 py-2 text-base leading-6 text-[var(--bbff-text)] placeholder:text-[var(--bbff-text-muted)] focus:outline-none disabled:opacity-50" />
    <motion.button layout="position" transition={bbffMotion.spring.ui} whileTap={{ scale: 0.92, transition: { duration: bbffMotion.duration.instant } }} type="button" aria-label={stopping ? stopLabel : sendLabel} title={stopping ? stopLabel : sendLabel} data-testid={sendTestId} disabled={stopping ? false : disabled || sendDisabled || !value.trim()} onClick={stopping ? onStop : onSubmit} className="relative inline-flex size-[52px] shrink-0 items-center justify-center rounded-full bg-[var(--bbff-send)] text-white transition-[background-color,color,opacity] duration-(--bbff-duration-fast) ease-(--bbff-ease-standard) hover:bg-white hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)] disabled:cursor-not-allowed disabled:opacity-60">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span key={stopping ? "stop" : "send"} initial={swap} animate={{ opacity: 1, rotate: 0 }} exit={swap} transition={{ duration: reduced ? bbffMotion.reducedDuration : bbffMotion.duration.instant }} className="inline-flex">{stopping ? <Square aria-hidden="true" size={18} strokeWidth={1.75} /> : <ArrowRight aria-hidden="true" size={20} strokeWidth={1.75} />}</motion.span>
      </AnimatePresence>
    </motion.button>
  </motion.div>;
}
