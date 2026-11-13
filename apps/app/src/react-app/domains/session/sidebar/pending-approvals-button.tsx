/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { redactTokenLikeText } from "@/app/utils";
import type { WorkspaceSessionGroup } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { t } from "@/i18n";
import { describePermissionRequest } from "../chat/permission-approval-modal";
import { QuestionPanel } from "../modals/question-modal";
import { describeRouteError } from "../../../shell/route-workspaces";
import { usePendingApprovals, type PendingApprovalRow } from "../sync/pending-approvals";
import { workspaceInteractionClient } from "../sync/session-sync";
import { replyToPermission, replyToQuestion } from "../sync/use-session-interactions";
import { formatSessionRelativeTime, workspaceLabel } from "./utils";

type Props = {
  selectedWorkspaceId: string;
  workspaceSessionGroups: WorkspaceSessionGroup[];
  onOpenSession: (workspaceId: string, sessionId: string) => void;
};

// Best-effort: the summary never shows metadata, and patterns lose token-like text.
const redactSummary = (value: string) =>
  redactTokenLikeText(value).replace(/\b([A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*=)\S+/gi, "$1[redacted]");

function describeRow(row: PendingApprovalRow, groups: WorkspaceSessionGroup[], selectedWorkspaceId: string) {
  const group = groups.find((item) => item.workspace.id === row.workspaceId);
  const byId = new Map((group?.sessions ?? []).map((item) => [item.id, item]));
  const asking = byId.get(row.sessionId);
  let top = asking;
  const seen = new Set<string>();
  while (top?.parentID && byId.has(top.parentID) && !seen.has(top.id)) {
    seen.add(top.id);
    top = byId.get(top.parentID);
  }
  // A parent outside the loaded list is still the session to open; its title is unknown.
  const parentUnloaded = Boolean(top?.parentID) && !byId.has(top!.parentID!);
  const rootId = parentUnloaded ? top!.parentID! : top?.id ?? row.sessionId;
  const rootTitle = (parentUnloaded ? "" : top?.title) || t("session.untitled");
  const summary = row.kind === "permission"
    ? (() => {
        const presentation = describePermissionRequest(row.permission);
        return { title: presentation.title, detail: redactSummary(`${presentation.permissionLabel} · ${presentation.scopeValue}`) };
      })()
    : { title: row.question.questions[0]?.header || t("common.question"), detail: row.question.questions[0]?.question ?? "" };
  return {
    rootId,
    rootTitle,
    requestedBy: asking && asking.id !== rootId ? asking.title || t("session.untitled") : null,
    workspace: row.workspaceId !== selectedWorkspaceId && group ? workspaceLabel(group.workspace) : null,
    ...summary,
  };
}

function ApprovalRow(props: { row: PendingApprovalRow; groups: WorkspaceSessionGroup[]; selectedWorkspaceId: string; onOpen: (row: PendingApprovalRow, rootId: string) => void }) {
  const { row } = props;
  const [busy, setBusy] = useState(false);
  const info = describeRow(row, props.groups, props.selectedWorkspaceId);
  const client = workspaceInteractionClient(row.workspaceId);
  const fail = (error: unknown) => toast.error(t("app.error_request_failed"), { description: describeRouteError(error) });
  const answerPermission = async (reply: "once" | "reject") => {
    if (!client || row.kind !== "permission" || busy) return;
    setBusy(true);
    try {
      await replyToPermission({ client, workspaceId: row.workspaceId, workspaceRoot: "", requestID: row.id, permission: row.permission, reply });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  const answerQuestion = async (answers: string[][]) => {
    if (!client || row.kind !== "question" || busy) return;
    setBusy(true);
    try {
      await replyToQuestion({ client, workspaceId: row.workspaceId, workspaceRoot: "", question: row.question, answers });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li data-pending-approval-row className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-medium">{info.rootTitle}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{formatSessionRelativeTime(row.receivedAt)}</span>
      </div>
      {info.workspace ? <div className="truncate text-xs text-muted-foreground">{info.workspace}</div> : null}
      {info.requestedBy ? <div className="truncate text-xs text-amber-11">{t("session.permission_requested_by", { session: info.requestedBy })}</div> : null}
      <div className="text-xs font-medium">{info.title}</div>
      <div className="line-clamp-3 break-words font-mono text-xs text-muted-foreground">{info.detail}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => props.onOpen(row, info.rootId)}>{t("approvals.open_session")}</Button>
        {client && row.kind === "permission" ? (
          <>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void answerPermission("reject")}>{t("session.deny")}</Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => void answerPermission("once")}>{t("session.allow_once")}</Button>
          </>
        ) : null}
      </div>
      {client && row.kind === "question" ? (
        <details className="rounded-lg border border-border">
          <summary className="cursor-pointer px-3 py-1.5 text-xs font-medium">{t("approvals.answer")}</summary>
          <QuestionPanel questions={row.question.questions} busy={busy} onReply={(answers) => void answerQuestion(answers)} />
        </details>
      ) : null}
    </li>
  );
}

/**
 * Count badge and list of everything waiting for a click, across the
 * workspaces this window streams. Click-only: no hotkeys, no Escape-to-reject,
 * and the panel opens with focus on its title, never on a reply button.
 */
export function PendingApprovalsButton(props: Props) {
  const rows = usePendingApprovals();
  const [open, setOpen] = useState(false);
  const [, setTick] = useState(0);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => setTick((value) => value + 1), 30_000);
    return () => clearInterval(timer);
  }, [open]);
  const label = rows.length > 0 ? t("approvals.count_label", { total: rows.length }) : t("approvals.title");
  const openRow = useMemo(() => (row: PendingApprovalRow, rootId: string) => {
    setOpen(false);
    props.onOpenSession(row.workspaceId, rootId);
  }, [props.onOpenSession]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            data-pending-approvals-trigger
            className="-ml-2 relative h-10 w-10 shrink-0 rounded-full p-0 text-[var(--bbff-text-muted)] transition-colors hover:bg-[var(--bbff-surface-strong)] hover:text-[var(--bbff-text)] aria-expanded:bg-[var(--bbff-surface-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bbff-border-focus)] titlebar-no-drag"
            title={t("approvals.title")}
            aria-label={label}
          >
            <ShieldCheck className="size-6" strokeWidth={1.75} />
            {rows.length > 0 ? (
              <span data-pending-approvals-count aria-hidden="true" className="absolute right-0 top-0 flex min-w-4 items-center justify-center rounded-full bg-sidebar-primary px-1 text-[10px] font-semibold leading-4 text-sidebar-primary-foreground">
                {rows.length}
              </span>
            ) : null}
          </Button>
        }
      />
      <PopoverContent
        align="start"
        side="right"
        sideOffset={8}
        initialFocus={titleRef}
        data-pending-approvals-panel
        className="w-96 max-w-[calc(100vw-1rem)] gap-0 rounded-xl p-0"
      >
        <div className="border-b border-border px-4 py-2.5">
          <PopoverTitle ref={titleRef} tabIndex={-1} className="text-sm font-semibold outline-none">{t("approvals.title")}</PopoverTitle>
        </div>
        {rows.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-muted-foreground">{t("approvals.empty")}</p>
        ) : (
          <ul className="max-h-[28rem] overflow-y-auto">
            {rows.map((row) => (
              <ApprovalRow key={`${row.workspaceId}:${row.kind}:${row.id}`} row={row} groups={props.workspaceSessionGroups} selectedWorkspaceId={props.selectedWorkspaceId} onOpen={openRow} />
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
