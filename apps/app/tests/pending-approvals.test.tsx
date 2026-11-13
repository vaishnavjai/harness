/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";

import type { Root } from "react-dom/client";

// base-ui reads the DOM at import time, so register happy-dom before importing it.
GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
const { createRoot } = await import("react-dom/client");
const { PendingApprovalsButton } = await import("../src/react-app/domains/session/sidebar/pending-approvals-button");
const { pendingApprovalRows, visibleApprovals } = await import("../src/react-app/domains/session/sync/pending-approvals");
const { useSessionActivityStore } = await import("../src/react-app/domains/session/status/session-activity-store");
const { getReactQueryClient } = await import("../src/react-app/infra/query-client");
const {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  seedPermissionState,
  seedQuestionState,
  workspaceInteractionClient,
} = await import("../src/react-app/domains/session/sync/session-sync");
afterAll(async () => { await GlobalRegistrator.unregister(); });

const permission = (id: string, sessionID: string) => ({
  id, sessionID, permission: "bash", patterns: ["echo ok"], metadata: {}, always: [],
});
const question = (id: string, sessionID: string) => ({
  id, sessionID, questions: [{ header: "Choice", question: "Pick one", options: [{ label: "Yes", description: "Proceed" }] }],
});

let roots: Root[] = [];
const realFetch = globalThis.fetch;
afterEach(() => {
  act(() => roots.forEach((root) => root.unmount()));
  roots = [];
  document.body.replaceChildren();
  Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: realFetch });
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

const inputA = { workspaceId: "workspace-a", baseUrl: "http://localhost/opencode", harnessToken: "token" };
const session = (id: string, title: string, parentID?: string) => ({ id, title, parentID, time: { updated: 1 } });
const groups = [
  { workspace: { id: "workspace-a", name: "Alpha", path: "/alpha", workspaceType: "local" }, sessions: [session("root-a", "Root task"), session("child-a", "Child agent", "root-a")], status: "ready" },
  { workspace: { id: "workspace-b", name: "Beta", path: "/beta", workspaceType: "local" }, sessions: [session("session-b", "Other task")], status: "ready" },
] as any;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function stubFetch() {
  const calls: Request[] = [];
  Object.defineProperty(globalThis, "fetch", {
    configurable: true, writable: true,
    value: async (request: RequestInfo | URL, init?: RequestInit) => { calls.push(new Request(request, init)); return Response.json(true); },
  });
  return calls;
}

/** Seed an ask that is already older than the 1.5 s grace. */
function seedAged<T>(seed: () => T, ageMs = 10_000): T {
  setSystemTime(Date.now() - ageMs);
  try { return seed(); } finally { setSystemTime(); }
}

async function mount(onOpenSession: (workspaceId: string, sessionId: string) => void = () => {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<PendingApprovalsButton selectedWorkspaceId="workspace-a" workspaceSessionGroups={groups} onOpenSession={onOpenSession} />));
  return container;
}
const bell = () => document.querySelector("button[aria-label^='Waiting for you']") as HTMLButtonElement;
async function openPanel() {
  await act(async () => {
    const init = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" } as const;
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) bell().dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, init) : new MouseEvent(type, init));
  });
  await act(async () => { await sleep(20); });
}
const panel = () => document.querySelector("[data-pending-approvals-panel]");
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.trim() === label) as HTMLButtonElement | undefined;

describe("pending approvals panel", () => {
  test("the badge counts visible asks and a row shows the root title, workspace, a redacted summary and the age", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(inputA);
    try {
      const container = await mount();
      expect(bell().getAttribute("aria-label")).toBe("Waiting for you");
      expect(container.textContent).not.toMatch(/\d/);
      await act(async () => {
        seedAged(() => seedPermissionState("workspace-b", "session-b", [{
          ...permission("perm-b", "session-b"), patterns: ["curl https://x.test/?token=abc123 API_KEY=sekrit"], metadata: { secret: "metadata-secret" },
        }] as any), 125_000);
        await sleep(10);
      });
      expect(bell().getAttribute("aria-label")).toBe("Waiting for you (1)");
      await openPanel();
      const text = panel()?.textContent ?? "";
      expect(text).toContain("Other task");
      expect(text).toContain("Beta");
      expect(text).toContain("2m");
      expect(text).toContain("[redacted]");
      for (const secret of ["abc123", "sekrit", "metadata-secret"]) expect(document.body.textContent).not.toContain(secret);
    } finally { cleanup(); }
  });

  test("Allow once and Deny reply once or reject through the engine and the rows disappear", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(inputA);
    const calls = stubFetch();
    try {
      seedAged(() => seedPermissionState("workspace-a", "root-a", [permission("perm-1", "root-a"), permission("perm-2", "root-a")]));
      await mount();
      await openPanel();
      await act(async () => { button("Allow once")!.click(); await sleep(30); });
      await act(async () => { button("Deny")!.click(); await sleep(30); });
      const bodies = await Promise.all(calls.map(async (call) => [new URL(call.url).pathname, (await call.json()).reply]));
      expect(bodies).toEqual([["/opencode/permission/perm-1/reply", "once"], ["/opencode/permission/perm-2/reply", "reject"]]);
      expect(JSON.stringify(bodies)).not.toContain("always");
      expect(pendingApprovalRows()).toEqual([]);
      expect(button("Allow once")).toBeUndefined();
    } finally { cleanup(); }
  });

  test("opening the panel focuses its title, not a reply button, and Escape closes it without replying", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(inputA);
    const calls = stubFetch();
    try {
      seedAged(() => seedPermissionState("workspace-a", "root-a", [permission("perm-1", "root-a")]));
      await mount();
      await openPanel();
      const active = document.activeElement as HTMLElement | null;
      expect(active?.closest("[data-pending-approvals-panel]")).toBeTruthy();
      expect(active?.tagName).not.toBe("BUTTON");
      await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await sleep(50); });
      expect(panel()).toBeNull();
      expect(calls).toEqual([]);
      expect(pendingApprovalRows()).toHaveLength(1);
    } finally { cleanup(); }
  });

  test("a question is answered in place and its row is removed", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(inputA);
    const calls = stubFetch();
    try {
      seedAged(() => seedQuestionState("workspace-a", "root-a", [question("q-1", "root-a")] as any));
      await mount();
      await openPanel();
      expect(panel()?.textContent).toContain("Pick one");
      const details = panel()!.querySelector("details")!;
      expect(details.querySelector("summary")?.textContent).toBe("Answer");
      await act(async () => { (Array.from(panel()!.querySelectorAll("button")).find((item) => item.textContent?.startsWith("Yes")) as HTMLElement).click(); await sleep(300); });
      expect(calls.map((call) => new URL(call.url).pathname)).toEqual(["/opencode/question/q-1/reply"]);
      expect((await calls[0]!.json()).answers).toEqual([["Yes"]]);
      expect(pendingApprovalRows()).toEqual([]);
    } finally { cleanup(); }
  });

  test("a sub-agent ask opens its root session and a workspace without a stream offers only Open session", async () => {
    const cleanup = __createWorkspaceSessionSyncForTest(inputA);
    const opened: Array<[string, string]> = [];
    try {
      seedAged(() => seedPermissionState("workspace-a", "child-a", [permission("perm-child", "child-a")]));
      seedAged(() => seedPermissionState("workspace-b", "session-b", [permission("perm-b", "session-b")]));
      await mount((workspaceId, sessionId) => opened.push([workspaceId, sessionId]));
      await openPanel();
      expect(panel()?.textContent).toContain("Root task");
      expect(panel()?.textContent).toContain("Child agent");
      const rows = Array.from(document.querySelectorAll("[data-pending-approval-row]"));
      expect(rows).toHaveLength(2);
      const rowB = rows.find((row) => row.textContent?.includes("Other task"))!;
      expect(Array.from(rowB.querySelectorAll("button")).map((item) => item.textContent?.trim())).toEqual(["Open session"]);
      const rowA = rows.find((row) => row.textContent?.includes("Root task"))!;
      await act(async () => { (Array.from(rowA.querySelectorAll("button")).find((item) => item.textContent?.trim() === "Open session") as HTMLElement).click(); await sleep(30); });
      expect(opened).toEqual([["workspace-a", "root-a"]]);
      expect(panel()).toBeNull();
    } finally { cleanup(); }
  });
});
