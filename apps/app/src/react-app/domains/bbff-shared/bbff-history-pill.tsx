/** @jsxImportSource react */
import { Clock3 } from "lucide-react";
import { GlassSurface } from "@/react-app/design-system/bbff";

export type BbffHistoryOption = { id: string; title: string };

export function BbffHistoryPill({ ariaLabel, value, options, placeholderLabel, placeholderDisabled = false, onSelect, testId, title }: {
  ariaLabel: string;
  value: string;
  options: BbffHistoryOption[];
  placeholderLabel: string;
  placeholderDisabled?: boolean;
  onSelect: (id: string | null) => void;
  testId?: string;
  title?: string;
}) {
  return <GlassSurface className="flex h-10 items-center gap-1 pl-3"><Clock3 size={16} aria-hidden="true" /><select value={value} onChange={(event) => onSelect(event.target.value || null)} className="h-full max-w-[180px] appearance-none bg-transparent px-2 text-sm text-white outline-none" aria-label={ariaLabel} data-testid={testId} title={title}><option value="" disabled={placeholderDisabled}>{placeholderLabel}</option>{options.map((option) => <option key={option.id} value={option.id}>{option.title}</option>)}</select></GlassSurface>;
}
