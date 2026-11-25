/** @jsxImportSource react */
import { useState } from "react";
import { motion } from "motion/react";
import { Check, Clock3, MoreHorizontal, type LucideIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { GlassSurface, bbffMotion, enterProps, rowStagger, useBbffReducedMotion } from "@/react-app/design-system/bbff";

export type BbffHistoryAction = { id: string; label: string; icon?: LucideIcon; onSelect: () => void; destructive?: boolean };
export type BbffHistoryItem = { id: string; title: string; actions?: BbffHistoryAction[] };
export type BbffHistorySection = { id: string; label: string; items: BbffHistoryItem[]; collapsedLabel?: string };

const SKIN_SCOPE = { "data-bbff-skin": "dark", "data-theme": "dark" } as const;
const PANEL_CLASS = "max-h-[60vh] w-72 rounded-2xl border border-[var(--bbff-border)] bg-[var(--bbff-surface-strong)] text-[var(--bbff-text)] backdrop-blur-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

function HistoryRow({ item, order, selected, onOpen, actionsLabel }: { item: BbffHistoryItem; order: number; selected: boolean; onOpen: (id: string) => void; actionsLabel: string }) {
  const reduced = useBbffReducedMotion();
  const enter = enterProps({ y: 6, duration: "fast", ease: "standard", delay: rowStagger(order, reduced) }, reduced);
  return <motion.div {...(order < bbffMotion.stagger.maxRows ? enter : {})} className="flex items-center gap-1" data-testid="bbff-history-row" data-item-id={item.id}>
    <DropdownMenuItem className="min-w-0 flex-1" onClick={() => onOpen(item.id)}>
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      {selected && <Check size={14} aria-label="Current" />}
    </DropdownMenuItem>
    {item.actions && item.actions.length > 0 && <DropdownMenuSub>
      <DropdownMenuSubTrigger className="size-8 shrink-0 justify-center p-0" aria-label={`${actionsLabel}: ${item.title}`} data-testid="bbff-history-row-actions"><MoreHorizontal size={16} aria-hidden="true" /></DropdownMenuSubTrigger>
      <DropdownMenuSubContent {...SKIN_SCOPE} className={PANEL_CLASS.replace("w-72", "w-auto min-w-40")}>
        {item.actions.map((action) => <DropdownMenuItem key={action.id} variant={action.destructive ? "destructive" : "default"} onClick={action.onSelect} data-testid={`bbff-history-action-${action.id}`}>{action.icon && <action.icon size={14} aria-hidden="true" />}{action.label}</DropdownMenuItem>)}
      </DropdownMenuSubContent>
    </DropdownMenuSub>}
  </motion.div>;
}

export function BbffHistoryMenu({ ariaLabel, title, testId, triggerLabel, selectedId, sections, newLabel, newDisabled = false, onNew, onSelect, actionsLabel }: {
  ariaLabel: string;
  title?: string;
  testId?: string;
  triggerLabel: string;
  selectedId: string | null;
  sections: BbffHistorySection[];
  newLabel: string;
  newDisabled?: boolean;
  onNew: () => void;
  onSelect: (id: string) => void;
  actionsLabel: string;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const offsets = sections.reduce<number[]>((acc, section, index) => [...acc, (acc[index] ?? 0) + section.items.length], [0]);
  const toggle = (id: string) => setExpanded((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  return <DropdownMenu>
    <DropdownMenuTrigger render={<GlassSurface as="button" className="flex h-10 items-center gap-1 px-3 text-sm text-white outline-none focus-visible:border-[var(--bbff-border-focus)]" aria-label={ariaLabel} title={title} data-testid={testId} />}>
      <Clock3 size={16} aria-hidden="true" /><span className="max-w-[180px] truncate px-2">{triggerLabel}</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent {...SKIN_SCOPE} className={PANEL_CLASS}>
      <DropdownMenuItem disabled={newDisabled} onClick={onNew} data-testid="bbff-history-new">{newLabel}</DropdownMenuItem>
      {sections.map((section, sectionIndex) => {
        const collapsed = section.collapsedLabel !== undefined && !expanded.has(section.id);
        return <DropdownMenuGroup key={section.id} data-testid={`bbff-history-section-${section.id}`}>
          {collapsed
            ? <DropdownMenuItem closeOnClick={false} onClick={() => toggle(section.id)} data-testid={`bbff-history-toggle-${section.id}`}>{section.collapsedLabel}</DropdownMenuItem>
            : <><DropdownMenuLabel>{section.label}</DropdownMenuLabel>{section.items.map((item, itemIndex) => <HistoryRow key={item.id} order={(offsets[sectionIndex] ?? 0) + itemIndex} item={item} selected={item.id === selectedId} onOpen={onSelect} actionsLabel={actionsLabel} />)}</>}
        </DropdownMenuGroup>;
      })}
    </DropdownMenuContent>
  </DropdownMenu>;
}
