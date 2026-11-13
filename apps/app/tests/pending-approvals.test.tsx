/** @jsxImportSource react */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import {
  pendingApprovalRows,
  visibleApprovals,
} from "../src/react-app/domains/session/sync/pending-approvals";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  seedPermissionState,
  seedQuestionState,
  workspaceInteractionClient,
} from "../src/react-app/domains/session/sync/session-sync";

const permission = (id: string, sessionID: string) => ({
  id, sessionID, permission: "bash", patterns: ["echo ok"], metadata: {}, always: [],
});
const question = (id: string, sessionID: string) => ({
  id, sessionID, questions: [{ header: "Choice", question: "Pick one", options: [{ label: "Yes", description: "Proceed" }] }],
});

afterEach(() => {
  setSystemTime();
  getReactQueryClient().clear();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {}, waitingByWorkspaceId: {} });
});

describe("pending approvals data", () => {
  test("rows from two workspaces carry their workspace and session, oldest first", () => {
    setSystemTime(2_000);
    seedQuestionState("workspace-b", "session-b", [question("q-b", "session-b")]);
    setSystemTime(1_000);
    seedPermissionState("workspace-a", "session-a", [permission("perm-a", "session-a")]);
    expect(pendingApprovalRows().map((row) => [row.kind, row.workspaceId, row.sessionId, row.id, row.receivedAt]))
      .toEqual([
        ["permission", "workspace-a", "session-a", "perm-a", 1_000],
        ["question", "workspace-b", "session-b", "q-b", 2_000],
      ]);
  });

  test("a reply event or a deleted session removes its rows", () => {
    const input = { workspaceId: "workspace-a", baseUrl: "http://localhost/opencode", harnessToken: "token" };
    const cleanup = __createWorkspaceSessionSyncForTest(input);
    try {
      seedPermissionState("workspace-a", "session-a", [permission("perm-a", "session-a")]);
      seedPermissionState("workspace-a", "session-b", [permission("perm-b", "session-b")]);
      expect(pendingApprovalRows()).toHaveLength(2);
      __applySessionSyncEventForTest(input, { type: "permission.replied", properties: { sessionID: "session-a", requestID: "perm-a", reply: "once" } } as any);
      expect(pendingApprovalRows().map((row) => row.id)).toEqual(["perm-b"]);
      __applySessionSyncEventForTest(input, { type: "session.deleted", properties: { info: { id: "session-b" } } } as any);
      expect(pendingApprovalRows()).toEqual([]);
    } finally { cleanup(); }
  });

  test("an ask younger than the grace is hidden and one answered inside it never appears", () => {
    setSystemTime(10_000);
    seedPermissionState("workspace-a", "session-a", [permission("perm-a", "session-a")]);
    expect(visibleApprovals(pendingApprovalRows(), 10_000 + 1_499)).toEqual([]);
    expect(visibleApprovals(pendingApprovalRows(), 10_000 + 1_500).map((row) => row.id)).toEqual(["perm-a"]);
    const input = { workspaceId: "workspace-a", baseUrl: "http://localhost/opencode", harnessToken: "token" };
    const cleanup = __createWorkspaceSessionSyncForTest(input);
    try {
      __applySessionSyncEventForTest(input, { type: "permission.replied", properties: { sessionID: "session-a", requestID: "perm-a", reply: "reject" } } as any);
      expect(visibleApprovals(pendingApprovalRows(), 20_000)).toEqual([]);
    } finally { cleanup(); }
  });

  test("a workspace has a reply client only while it has a sync entry", () => {
    const input = { workspaceId: "workspace-a", baseUrl: "http://localhost/opencode", harnessToken: "token" };
    expect(workspaceInteractionClient("workspace-a")).toBeNull();
    const cleanup = __createWorkspaceSessionSyncForTest(input);
    try {
      expect(workspaceInteractionClient("workspace-a")).not.toBeNull();
      expect(workspaceInteractionClient("workspace-b")).toBeNull();
    } finally { cleanup(); }
    expect(workspaceInteractionClient("workspace-a")).toBeNull();
  });
});
