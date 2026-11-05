/** @jsxImportSource react */
import { useEffect, useRef, type InputEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Square } from "lucide-react";

type Props = { value: string; onChange: (value: string) => void; onSubmit: () => void; placeholder: string; disabled?: boolean; leading?: ReactNode; sendLabel: string; busy?: boolean; onStop?: () => void; stopLabel?: string; ariaLabel: string; testId?: string; sendTestId?: string };
export function InputPill({ value, onChange, onSubmit, placeholder, disabled = false, leading, sendLabel, busy = false, onStop, stopLabel, ariaLabel, testId, sendTestId }: Props) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const element = textarea.current; if (!element) return; element.style.height = "auto"; element.style.height = `${Math.min(element.scrollHeight, 144)}px`; }, [value]);
  const change = (event: InputEvent<HTMLTextAreaElement>) => onChange(event.currentTarget.value);
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing === true) return; event.preventDefault(); if (!disabled && value.trim()) onSubmit(); };
  const stopping = busy && onStop !== undefined;
  return <div className={`flex min-h-16 items-end gap-3 rounded-full border border-[var(--bbff-border-strong)] bg-[var(--bbff-surface)] p-2 shadow-[var(--bbff-glow)] focus-within:border-[var(--bbff-border-strong)] ${value.includes("\n") ? "rounded-[28px]" : ""}`}>
    {leading && <div className="flex shrink-0 items-center self-center">{leading}</div>}
    <textarea ref={textarea} rows={1} value={value} disabled={disabled} aria-label={ariaLabel} placeholder={placeholder} data-testid={testId} onInput={change} onKeyDown={keyDown} className="max-h-36 min-h-10 flex-1 resize-none self-center bg-transparent px-2 py-2 text-base leading-6 text-[var(--bbff-text)] placeholder:text-[var(--bbff-text-muted)] focus:outline-none disabled:opacity-50" />
    <button type="button" aria-label={stopping ? stopLabel : sendLabel} title={stopping ? stopLabel : sendLabel} data-testid={sendTestId} disabled={stopping ? false : disabled || !value.trim()} onClick={stopping ? onStop : onSubmit} className="inline-flex size-[52px] shrink-0 items-center justify-center rounded-full bg-[var(--bbff-send)] text-white transition-colors hover:bg-white hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-strong)] disabled:cursor-not-allowed disabled:opacity-40">{stopping ? <Square aria-hidden="true" size={18} /> : <ArrowRight aria-hidden="true" size={20} />}</button>
  </div>;
}
