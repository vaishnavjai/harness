/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Reflect.deleteProperty(Element.prototype, "animate");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
const { createRoot } = await import("react-dom/client");
const { BbffHarnessHistory } = await import("../src/react-app/domains/bbff-shared/bbff-harness-history");
const { BbffHistoryMenu } = await import("../src/react-app/domains/bbff-shared/bbff-history-menu");

const roots: Root[] = [];
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); });
afterAll(async () => { if (registeredDom) await GlobalRegistrator.unregister(); });

function render(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
}

const byTestId = (id: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));

async function press(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    element.click();
  });
}

const openMenu = (testId: string) => press(byTestId(testId)[0]!);
const rowTitles = () => byTestId("bbff-history-row").map((row) => row.querySelector("span")?.textContent);
const sectionIds = () => Array.from(document.querySelectorAll("[data-testid^='bbff-history-section-']")).map((node) => node.getAttribute("data-testid")!.replace("bbff-history-section-", ""));

const sessions = [
  { id: "a", title: "Alpha", time: { updated: 10 } },
  { id: "b", title: "Bravo", time: { updated: 30 } },
  { id: "c", title: "Charlie", time: { updated: 20 } },
  { id: "d", title: "Delta", time: { updated: 5, archived: 6 } },
];

function harness(overrides: Partial<Parameters<typeof BbffHarnessHistory>[0]> = {}) {
  const callbacks = {
    onOpenSession: mock((_id: string) => {}),
    onCreateTask: mock(() => {}),
    onTogglePin: mock((_id: string) => {}),
    onRename: mock((_id: string) => {}),
    onArchive: mock((_id: string, _archived: boolean) => {}),
    onDelete: mock((_id: string) => {}),
  };
  render(<BbffHarnessHistory sessions={sessions} pinnedIds={["c"]} selectedSessionId="b" newTaskDisabled={false} {...callbacks} {...overrides} />);
  return callbacks;
}

async function openRowActions(rowId: string) {
  const row = byTestId("bbff-history-row").find((node) => node.dataset.itemId === rowId)!;
  await press(row.querySelector<HTMLElement>("[data-testid='bbff-history-row-actions']")!);
}

async function runAction(rowId: string, actionId: string) {
  await openRowActions(rowId);
  await act(async () => { byTestId(`bbff-history-action-${actionId}`)[0]!.click(); });
}

describe("BBFF history menu, Harness screen", () => {
  test("shows Pinned, Recent and a collapsed Archived section in order, without repeating pinned items", async () => {
    harness();
    await openMenu("bbff-session-history");
    expect(sectionIds()).toEqual(["pinned", "recent", "archived"]);
    expect(rowTitles()).toEqual(["Charlie", "Bravo", "Alpha"]);
    expect(byTestId("bbff-history-toggle-archived")[0]?.textContent).toBe("Show archived (1)");
  });

  test("omits Pinned when nothing is pinned and Archived when nothing is archived", async () => {
    harness({ pinnedIds: [], sessions: sessions.slice(0, 3) });
    await openMenu("bbff-session-history");
    expect(sectionIds()).toEqual(["recent"]);
  });

  test("Archived stays collapsed until clicked", async () => {
    harness();
    await openMenu("bbff-session-history");
    expect(rowTitles()).not.toContain("Delta");
    await act(async () => { byTestId("bbff-history-toggle-archived")[0]!.click(); });
    expect(rowTitles()).toContain("Delta");
  });

  test("selecting a row opens that session and New task creates one", async () => {
    const callbacks = harness();
    await openMenu("bbff-session-history");
    await act(async () => { byTestId("bbff-history-row")[2]!.querySelector<HTMLElement>("[data-slot='dropdown-menu-item']")!.click(); });
    expect(callbacks.onOpenSession).toHaveBeenCalledWith("a");
    await openMenu("bbff-session-history");
    await act(async () => { byTestId("bbff-history-new")[0]!.click(); });
    expect(callbacks.onCreateTask).toHaveBeenCalledTimes(1);
  });

  test("each row action calls its callback with the session id", async () => {
    const callbacks = harness();
    await openMenu("bbff-session-history");
    await runAction("a", "pin");
    expect(callbacks.onTogglePin).toHaveBeenCalledWith("a");
    await openMenu("bbff-session-history");
    await runAction("a", "rename");
    expect(callbacks.onRename).toHaveBeenCalledWith("a");
    await openMenu("bbff-session-history");
    await runAction("a", "archive");
    expect(callbacks.onArchive).toHaveBeenCalledWith("a", true);
    await openMenu("bbff-session-history");
    await runAction("a", "delete");
    expect(callbacks.onDelete).toHaveBeenCalledWith("a");
  });

  test("archived rows offer Restore", async () => {
    const callbacks = harness();
    await openMenu("bbff-session-history");
    await act(async () => { byTestId("bbff-history-toggle-archived")[0]!.click(); });
    await runAction("d", "archive");
    expect(callbacks.onArchive).toHaveBeenCalledWith("d", false);
  });

  test("Delete is only offered when the page can delete", async () => {
    harness({ onDelete: undefined });
    await openMenu("bbff-session-history");
    await openRowActions("a");
    expect(byTestId("bbff-history-action-pin")).toHaveLength(1);
    expect(byTestId("bbff-history-action-delete")).toHaveLength(0);
  });

  test("Escape closes the menu", async () => {
    harness();
    await openMenu("bbff-session-history");
    expect(byTestId("bbff-history-new")).toHaveLength(1);
    await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(byTestId("bbff-history-new")).toHaveLength(0);
  });
});

describe("BBFF history menu, Chat screen", () => {
  test("offers Delete as a row action and no separate delete button", async () => {
    const onDelete = mock(() => {});
    render(<BbffHistoryMenu ariaLabel="Select past chat" testId="bbff-chat-history" triggerLabel="Chat one" selectedId="one" newLabel="New chat" onNew={() => {}} onSelect={() => {}} actionsLabel="Actions" sections={[{ id: "recent", label: "Recent", items: [{ id: "one", title: "Chat one", actions: [{ id: "delete", label: "Delete chat", destructive: true, onSelect: onDelete }] }] }]} />);
    expect(document.querySelector("[aria-label='Delete this chat']")).toBeNull();
    await openMenu("bbff-chat-history");
    await runAction("one", "delete");
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
