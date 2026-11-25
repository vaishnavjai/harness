/** @jsxImportSource react */
import { Archive, ArchiveRestore, Pencil, Pin, PinOff, Trash2 } from "lucide-react";
import { t } from "@/i18n";
import { BbffHistoryMenu, type BbffHistoryAction, type BbffHistorySection } from "./bbff-history-menu";

export type BbffHarnessSession = { id: string; title: string; time?: { updated?: number | null; created?: number | null; archived?: number | null } };

const RECENT_LIMIT = 50;
const updatedAt = (session: BbffHarnessSession) => session.time?.updated ?? session.time?.created ?? 0;
const byNewest = (left: BbffHarnessSession, right: BbffHarnessSession) => updatedAt(right) - updatedAt(left);

export function BbffHarnessHistory({ sessions, pinnedIds, selectedSessionId, newTaskDisabled, onOpenSession, onCreateTask, onTogglePin, onRename, onArchive, onDelete }: {
  sessions: BbffHarnessSession[];
  pinnedIds: string[];
  selectedSessionId: string | null;
  newTaskDisabled: boolean;
  onOpenSession: (sessionId: string) => void;
  onCreateTask: () => void;
  onTogglePin: (sessionId: string) => void;
  onRename?: (sessionId: string) => void;
  onArchive?: (sessionId: string, archived: boolean) => void;
  onDelete?: (sessionId: string) => void;
}) {
  const titled = (session: BbffHarnessSession) => ({ id: session.id, title: session.title.trim() || "Untitled" });
  const actionsFor = (session: BbffHarnessSession): BbffHistoryAction[] => {
    const archived = Boolean(session.time?.archived);
    const pinned = pinnedIds.includes(session.id);
    const actions: BbffHistoryAction[] = [];
    if (!archived) actions.push({ id: "pin", label: t(pinned ? "session_management.unpin_session" : "session_management.pin_session"), icon: pinned ? PinOff : Pin, onSelect: () => onTogglePin(session.id) });
    if (onRename) actions.push({ id: "rename", label: t("workspace_list.rename_session"), icon: Pencil, onSelect: () => onRename(session.id) });
    if (onArchive) actions.push({ id: "archive", label: t(archived ? "session_management.restore_session" : "session_management.archive_session"), icon: archived ? ArchiveRestore : Archive, onSelect: () => onArchive(session.id, !archived) });
    if (onDelete) actions.push({ id: "delete", label: t("workspace_list.delete_session"), icon: Trash2, destructive: true, onSelect: () => onDelete(session.id) });
    return actions;
  };
  const item = (session: BbffHarnessSession) => ({ ...titled(session), actions: actionsFor(session) });
  const live = sessions.filter((session) => !session.time?.archived);
  const pinned = pinnedIds.flatMap((id) => live.filter((session) => session.id === id));
  const recent = live.filter((session) => !pinnedIds.includes(session.id)).sort(byNewest).slice(0, RECENT_LIMIT);
  const archived = sessions.filter((session) => session.time?.archived).sort(byNewest);
  const sections: BbffHistorySection[] = [];
  if (pinned.length > 0) sections.push({ id: "pinned", label: t("bbff_shell.section_pinned"), items: pinned.map(item) });
  sections.push({ id: "recent", label: t("bbff_shell.section_recent"), items: recent.map(item) });
  if (archived.length > 0) sections.push({ id: "archived", label: t("bbff_shell.section_archived"), items: archived.map(item), collapsedLabel: t("bbff_shell.show_archived", { n: archived.length }) });
  const current = sessions.find((session) => session.id === selectedSessionId);
  return <BbffHistoryMenu ariaLabel={t("bbff_shell.history_aria")} title={t("bbff_shell.history_label")} testId="bbff-session-history" triggerLabel={current ? titled(current).title : t("bbff_shell.new_task")} selectedId={selectedSessionId} sections={sections} newLabel={t("bbff_shell.new_task")} newDisabled={newTaskDisabled} onNew={onCreateTask} onSelect={onOpenSession} actionsLabel={t("bbff_shell.row_actions")} />;
}
