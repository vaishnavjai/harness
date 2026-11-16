// Every permission ask and question the desktop is waiting on, across the
// workspaces whose streams are running. No store of its own: it reads the
// waiting index and the per-session ask caches the stream already keeps.
import { useMemo } from "react";

import type { PendingPermission, PendingQuestion } from "@/app/types";
import { useQueryCacheArrayState } from "@/react-app/infra/query-cache-state";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { permissionKey, questionKey } from "./session-sync";

type Waiting = Record<string, Record<string, unknown>>;
type RowBase = { workspaceId: string; sessionId: string; id: string; receivedAt: number };
export type PendingApprovalRow =
  | (RowBase & { kind: "permission"; permission: PendingPermission })
  | (RowBase & { kind: "question"; question: PendingQuestion });

const emptyAsks: never[] = [];
const byAge = (left: PendingApprovalRow, right: PendingApprovalRow) =>
  left.receivedAt - right.receivedAt || left.id.localeCompare(right.id);

/** Join the cached asks of the waiting sessions into rows, oldest first. */
export function buildPendingApprovalRows(
  waiting: Waiting,
  permissions: readonly PendingPermission[],
  questions: readonly PendingQuestion[],
): PendingApprovalRow[] {
  const workspaceBySession = new Map<string, string>();
  for (const [workspaceId, sessions] of Object.entries(waiting)) {
    for (const sessionId of Object.keys(sessions)) workspaceBySession.set(sessionId, workspaceId);
  }
  const rows: PendingApprovalRow[] = [];
  for (const permission of permissions) {
    if (permission.harnessAutoAnswer) continue;
    const workspaceId = workspaceBySession.get(permission.sessionID);
    if (workspaceId) rows.push({ kind: "permission", workspaceId, sessionId: permission.sessionID, id: permission.id, receivedAt: permission.receivedAt, permission });
  }
  for (const question of questions) {
    const workspaceId = workspaceBySession.get(question.sessionID);
    if (workspaceId) rows.push({ kind: "question", workspaceId, sessionId: question.sessionID, id: question.id, receivedAt: question.receivedAt, question });
  }
  return rows.sort(byAge);
}

/** Snapshot read, for tests and one-off callers. The hook below is the live view. */
export function pendingApprovalRows(): PendingApprovalRow[] {
  const waiting = useSessionActivityStore.getState().waitingByWorkspaceId;
  const queryClient = getReactQueryClient();
  const permissions: PendingPermission[] = [];
  const questions: PendingQuestion[] = [];
  for (const [workspaceId, sessions] of Object.entries(waiting)) {
    for (const sessionId of Object.keys(sessions)) {
      permissions.push(...(queryClient.getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId)) ?? []));
      questions.push(...(queryClient.getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId)) ?? []));
    }
  }
  return buildPendingApprovalRows(waiting, permissions, questions);
}

export function usePendingApprovals(): PendingApprovalRow[] {
  const waiting = useSessionActivityStore((state) => state.waitingByWorkspaceId);
  const targets = useMemo(
    () => Object.entries(waiting).flatMap(([workspaceId, sessions]) => Object.keys(sessions).map((sessionId) => ({ workspaceId, sessionId }))),
    [waiting],
  );
  const permissions = useQueryCacheArrayState<PendingPermission>(
    useMemo(() => targets.map((target) => permissionKey(target.workspaceId, target.sessionId)), [targets]),
    emptyAsks,
  );
  const questions = useQueryCacheArrayState<PendingQuestion>(
    useMemo(() => targets.map((target) => questionKey(target.workspaceId, target.sessionId)), [targets]),
    emptyAsks,
  );
  return useMemo(() => buildPendingApprovalRows(waiting, permissions, questions), [waiting, permissions, questions]);
}
