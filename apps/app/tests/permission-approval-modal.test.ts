import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import React, { act, type ReactNode } from "react";
import type { PendingPermission } from "../src/app/types";

import {
  PermissionApprovalPanel,
  permissionDetailRows,
} from "../src/react-app/domains/session/chat/permission-approval-modal";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function mount(node: ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(node));
  cleanups.push(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  return host;
}

function pendingPermission(overrides: Partial<PendingPermission> = {}): PendingPermission {
  return {
    id: "permission-1",
    sessionID: "session-1",
    permission: "bash",
    patterns: ["rm -rf dist"],
    metadata: {},
    always: {
      session: false,
      project: false,
    },
    receivedAt: 1,
    protocol: "legacy",
    ...overrides,
  };
}

describe("permission approval modal helpers", () => {
  test("surfaces risk-bearing metadata as review rows", () => {
    expect(
      permissionDetailRows({
        command: "rm -rf dist",
        description: "Remove build output",
        cwd: "/workspace/project",
        filepath: "/workspace/project/src/app.ts",
        diff: "-old\n+new",
        output: "not shown before approval",
      }).map((row) => [row.label, row.value]),
    ).toEqual([
      ["Command", "rm -rf dist"],
      ["Description", "Remove build output"],
      ["Working directory", "/workspace/project"],
      ["File", "/workspace/project/src/app.ts"],
      ["Diff", "-old\n+new"],
    ]);
  });

  test("deduplicates alternate file metadata keys", () => {
    expect(
      permissionDetailRows({
        filepath: "/workspace/project/a.ts",
        filePath: "/workspace/project/b.ts",
      }).map((row) => [row.label, row.value]),
    ).toEqual([["File", "/workspace/project/a.ts"]]);
  });

  test("summarizes apply-patch file metadata", () => {
    expect(
      permissionDetailRows({
        files: [
          { type: "add", relativePath: "src/new.ts" },
          { type: "delete", filePath: "/workspace/project/src/old.ts" },
          { type: "", path: "src/update.ts" },
        ],
      }).map((row) => [row.label, row.value]),
    ).toEqual([
      ["Files", "add: src/new.ts\ndelete: /workspace/project/src/old.ts\nchange: src/update.ts"],
    ]);
  });

  test("renders exactly two buttons (Deny, Allow once), replies once/reject on click, Escape rejects, and has no allow for session", async () => {
    const respondPermission = mock((_id: string, _reply: "once" | "reject") => {});
    const host = await mount(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission(),
        respondPermission,
      }),
    );

    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button")];
    const buttonTexts = buttons.map((button) => button.textContent?.replace(/\s+/g, " ").trim());
    expect(buttonTexts).toEqual(["Deny", "Allow once"]);
    expect(host.textContent).not.toContain("Allow for session");

    // Click Allow once
    await act(async () => {
      buttons[1]?.click();
    });
    expect(respondPermission).toHaveBeenCalledWith("permission-1", "once");

    // Click Deny
    await act(async () => {
      buttons[0]?.click();
    });
    expect(respondPermission).toHaveBeenCalledWith("permission-1", "reject");

    // Escape replies reject
    const panel = host.querySelector<HTMLElement>("[tabindex]");
    expect(panel).not.toBeNull();
    await act(async () => {
      panel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(respondPermission).toHaveBeenCalledWith("permission-1", "reject");
  });

  test("uses readable labels for generic permission titles", async () => {
    const host = await mount(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({ permission: "todowrite" }),
        respondPermission: () => {},
      }),
    );

    expect(host.textContent).toContain("Approve Todo write?");
    expect(host.textContent).not.toContain("Approve todowrite?");
  });

  test("identifies a permission requested by a child session", async () => {
    const host = await mount(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({ sessionID: "session-child" }),
        sourceTitle: "Investigate the deployment failure",
        respondPermission: () => {},
      }),
    );

    expect(host.querySelector('[data-permission-source="child-session"]')).not.toBeNull();
    expect(host.textContent).toContain("Requested by Investigate the deployment failure");
  });
});
