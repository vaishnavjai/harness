/** @jsxImportSource react */
import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";

let managed = true;
mock.module("@/app/lib/bbff-mode", () => ({ isBbffManagedBuild: () => managed }));
mock.module("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

test("active session toggle is limited to desktop BBFF and returns to chat", async () => {
  const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
  if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
  const [{ ActiveSessionBbffModeToggle }, { MemoryRouter, useLocation }] = await Promise.all([
    import("../src/react-app/domains/session/surface/session-surface"),
    import("react-router"),
  ]);
  const Location = () => <output data-testid="location">{useLocation().pathname}</output>;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (isManaged: boolean) => {
    managed = isManaged;
    return <MemoryRouter initialEntries={["/session"]}><ActiveSessionBbffModeToggle /><Location /></MemoryRouter>;
  };
  try {
    await act(async () => root.render(render(true)));
    const harness = container.querySelector<HTMLButtonElement>('button[role="radio"][aria-checked="true"]');
    expect(harness?.textContent).toContain("Harness");
    const chat = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')).find((button) => button.textContent?.includes("Chat"));
    expect(chat).not.toBeUndefined();
    await act(async () => chat?.click());
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe("/bbff");

    await act(async () => root.render(render(false)));
    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    mock.restore();
    if (registeredDom) await GlobalRegistrator.unregister();
  }
});
