/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";

import { createHarnessServerClient } from "../src/app/lib/harness-server";
import { t } from "../src/i18n";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
// react-dom, Base UI and React Query (it decides "server or browser" on load) must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { SessionAutoModeControl, SessionAutoModePermissionHint } = await import(
  "../src/react-app/domains/session/surface/composer/session-auto-mode"
);

const BASE = "http://127.0.0.1:4777";
const SESSION = "ses_auto_1";
const EXPIRES = 4_000_000_000_000;
type Call = { method: string; path: string; body: unknown; authorization: string | null };

/** A stand-in Harness server for /session-auto-mode, reached through the real client and fetch. */
function fakeServer(initial: boolean) {
  const calls: Call[] = [];
  const server = { enabled: initial };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init?.headers);
    calls.push({ method: init?.method ?? "GET", path: url.pathname, body, authorization: headers.get("authorization") });
    if (init?.method === "PUT") server.enabled = body.enabled === true;
    return Response.json({ enabled: server.enabled, expiresAt: server.enabled ? EXPIRES : null });
  }) as typeof fetch;
  cleanups.push(async () => {
    globalThis.fetch = realFetch;
  });
  return { calls, server, puts: () => calls.filter((call) => call.method === "PUT") };
}

const setBbffBuild = (on: boolean) => {
  const target = window as unknown as { __HARNESS_ELECTRON__?: unknown };
  if (on) target.__HARNESS_ELECTRON__ = { meta: { distribution: { supabaseUrl: "https://fake-project.supabase.test", supabaseAnonKey: "fake-anon-key" } } };
  else delete target.__HARNESS_ELECTRON__;
};

const cleanups: (() => Promise<void>)[] = [];
beforeEach(() => setBbffBuild(true));
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  jest.useRealTimers();
  setBbffBuild(false);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function mount(node: (client: ReturnType<typeof createHarnessServerClient>) => ReactNode) {
  const client = createHarnessServerClient({ baseUrl: BASE, token: "fake-client-token" });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={queryClient}>{node(client)}</QueryClientProvider>));
  cleanups.push(async () => {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
  });
  return host;
}

async function flush() {
  for (let index = 0; index < 5; index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent?.trim() === text);
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]');

describe("session auto mode control", () => {
  test("renders only in BBFF builds", async () => {
    setBbffBuild(false);
    const outside = fakeServer(false);
    const plain = await mount((client) => <SessionAutoModeControl client={client} sessionId={SESSION} />);
    await flush();
    expect(plain.innerHTML).toBe("");
    expect(outside.calls).toEqual([]);

    setBbffBuild(true);
    const host = await mount((client) => <SessionAutoModeControl client={client} sessionId={SESSION} />);
    await flush();
    expect(button(t("bbff_feature.auto_mode.button"))).toBeDefined();
    expect(host.querySelector('[data-testid="auto-mode-badge"]')).toBeNull();
    expect(outside.calls).toEqual([{ method: "GET", path: `/session-auto-mode/${SESSION}`, body: undefined, authorization: "Bearer fake-client-token" }]);
  });

  test("the dialog warns, focuses Cancel, and Cancel or Escape never call the server", async () => {
    const fake = fakeServer(false);
    await mount((client) => <SessionAutoModeControl client={client} sessionId={SESSION} />);
    await flush();

    await act(async () => button(t("bbff_feature.auto_mode.button"))?.click());
    await flush();
    expect(dialog()?.textContent).toContain("Turn on auto mode for this chat?");
    expect(dialog()?.textContent).toContain("read and write files outside the workspace");
    expect(dialog()?.textContent).toContain("Folder access excludes system folders, your home folder as a whole, password and credential folders, browser data and app data.");
    expect(dialog()?.textContent).toContain("It still asks before anything that deletes, spends money or publishes");
    expect(dialog()?.textContent).toContain("click and type in the browser");
    expect(dialog()?.textContent).toContain("though checks can miss things");
    expect(dialog()?.textContent).toContain("after 8 hours");
    expect(button("Turn on auto mode")).toBeDefined();
    expect(document.activeElement?.textContent?.trim()).toBe("Cancel");

    await act(async () => button("Cancel")?.click());
    await flush();
    expect(dialog()).toBeNull();

    await act(async () => button(t("bbff_feature.auto_mode.button"))?.click());
    await flush();
    expect(dialog()).not.toBeNull();
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush();
    expect(dialog()).toBeNull();
    expect(fake.puts()).toEqual([]);
    expect(document.querySelector('[data-testid="auto-mode-badge"]')).toBeNull();
  });

  test("confirming turns it on with exactly one PUT, then shows the red badge", async () => {
    const fake = fakeServer(false);
    await mount((client) => <SessionAutoModeControl client={client} sessionId={SESSION} />);
    await flush();
    await act(async () => button(t("bbff_feature.auto_mode.button"))?.click());
    await flush();
    await act(async () => button("Turn on auto mode")?.click());
    await flush();

    expect(fake.puts()).toEqual([{ method: "PUT", path: `/session-auto-mode/${SESSION}`, body: { enabled: true }, authorization: "Bearer fake-client-token" }]);
    const badge = document.querySelector<HTMLElement>('[data-testid="auto-mode-badge"]');
    expect(badge?.textContent).toContain("Auto mode on");
    expect(badge?.className).toContain("bg-amber-3");
    expect(badge?.className).not.toContain("red");
    expect(button("Turn off")).toBeDefined();
    expect(button(t("bbff_feature.auto_mode.button"))).toBeUndefined();
  });

  test("the badge's Turn off sends enabled:false without asking", async () => {
    const fake = fakeServer(true);
    await mount((client) => <SessionAutoModeControl client={client} sessionId={SESSION} />);
    await flush();
    expect(document.querySelector('[data-testid="auto-mode-badge"]')).not.toBeNull();

    await act(async () => button("Turn off")?.click());
    await flush();
    expect(dialog()).toBeNull();
    expect(fake.puts()).toEqual([{ method: "PUT", path: `/session-auto-mode/${SESSION}`, body: { enabled: false }, authorization: "Bearer fake-client-token" }]);
    expect(document.querySelector('[data-testid="auto-mode-badge"]')).toBeNull();
    expect(button(t("bbff_feature.auto_mode.button"))).toBeDefined();
  });

  test("expiry on the server removes the badge at the next 60 second re-check", async () => {
    jest.useFakeTimers();
    const fake = fakeServer(true);
    const settle = async () => {
      for (let index = 0; index < 5; index++) await act(async () => jest.advanceTimersByTime(1));
    };
    await mount((client) => (
      <>
        <SessionAutoModeControl client={client} sessionId={SESSION} />
        <SessionAutoModePermissionHint client={client} sessionId={SESSION} />
      </>
    ));
    await settle();
    expect(document.querySelector('[data-testid="auto-mode-badge"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="auto-mode-permission-hint"]')?.textContent).toBe(
      "Auto mode did not approve this one because it can delete things, spend money or is outside what auto mode covers.",
    );

    fake.server.enabled = false; // the 8 hours ran out on the server
    await act(async () => jest.advanceTimersByTime(59_000));
    await settle();
    expect(document.querySelector('[data-testid="auto-mode-badge"]')).not.toBeNull();
    await act(async () => jest.advanceTimersByTime(1_000));
    await settle();
    expect(document.querySelector('[data-testid="auto-mode-badge"]')).toBeNull();
    expect(document.querySelector('[data-testid="auto-mode-permission-hint"]')).toBeNull();
    expect(fake.puts()).toEqual([]);
  });

  test("the permission hint stays hidden when auto mode is off", async () => {
    fakeServer(false);
    const host = await mount((client) => <SessionAutoModePermissionHint client={client} sessionId={SESSION} />);
    await flush();
    expect(host.innerHTML).toBe("");
  });
});
