/** @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";

import type {
  GatewayTokenSyncProvider,
  GatewayTokenSyncSession,
} from "../src/app/lib/bbff-gateway-sync";
import type { BbffAuthStatus } from "../src/react-app/domains/cloud/bbff-auth-state";
import {
  BbffGatewayTokenSync,
  type GatewaySyncClient,
} from "../src/react-app/shell/use-bbff-gateway-token-sync";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class FakeProvider implements GatewayTokenSyncProvider {
  private session: GatewayTokenSyncSession | null = null;
  public listeners = new Set<(session: GatewayTokenSyncSession | null) => void>();
  public unsubscribeCount = 0;

  constructor(initialSession: GatewayTokenSyncSession | null = null) {
    this.session = initialSession;
  }

  async getSession(): Promise<GatewayTokenSyncSession | null> {
    return this.session;
  }

  subscribe(cb: (session: GatewayTokenSyncSession | null) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.unsubscribeCount++;
      this.listeners.delete(cb);
    };
  }

  emit(session: GatewayTokenSyncSession | null): void {
    this.session = session;
    for (const listener of Array.from(this.listeners)) {
      listener(session);
    }
  }
}

class FakeClient implements GatewaySyncClient {
  public pushedTokens: string[] = [];
  public clearedCount = 0;

  async putGatewaySession(accessToken: string): Promise<void> {
    this.pushedTokens.push(accessToken);
  }

  async deleteGatewaySession(): Promise<void> {
    this.clearedCount++;
  }
}

let navFunction: ReturnType<typeof useNavigate> | null = null;
function NavProbe() {
  navFunction = useNavigate();
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function navigate(to: string) {
  if (!navFunction) throw new Error("Navigation probe is not mounted");
  await act(async () => {
    navFunction!(to);
  });
  await flushPromises();
}

function TestAppShell({
  client,
  authStatus,
  tokenProvider,
  syncPlacement = "app",
}: {
  client: FakeClient;
  authStatus: BbffAuthStatus;
  tokenProvider: FakeProvider;
  syncPlacement?: "app" | "session-route";
}) {
  return (
    <>
      <NavProbe />
      {syncPlacement === "app" && (
        <BbffGatewayTokenSync
          client={client}
          authStatus={authStatus}
          tokenProvider={tokenProvider}
        />
      )}
      <Routes>
        <Route
          path="/session"
          element={
            <div>
              {syncPlacement === "session-route" && (
                <BbffGatewayTokenSync
                  client={client}
                  authStatus={authStatus}
                  tokenProvider={tokenProvider}
                />
              )}
              Session Screen
            </div>
          }
        />
        <Route path="/bbff" element={<div>BBFF Chat Screen</div>} />
        <Route path="/settings" element={<div>Settings Screen</div>} />
      </Routes>
    </>
  );
}

async function mountApp(props: {
  client: FakeClient;
  authStatus: BbffAuthStatus;
  tokenProvider: FakeProvider;
  syncPlacement?: "app" | "session-route";
  initialPath?: string;
}) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[props.initialPath ?? "/session"]}>
        <TestAppShell {...props} />
      </MemoryRouter>,
    );
  });
  await flushPromises();
}

describe("BbffGatewayTokenSync", () => {
  let client: FakeClient;
  let provider: FakeProvider;

  beforeEach(() => {
    client = new FakeClient();
    provider = new FakeProvider({ accessToken: "token-initial-1" });
    navFunction = null;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
  });

  test("(a) pushes when signed in", async () => {
    await mountApp({ client, authStatus: "signed_in", tokenProvider: provider });
    expect(client.pushedTokens).toEqual(["token-initial-1"]);
  });

  test("(b) FAILS on the current code: route-scoped sync inside session-route stops on /bbff", async () => {
    // Current code pattern: sync effect is inside the session route component
    await mountApp({
      client,
      authStatus: "signed_in",
      tokenProvider: provider,
      syncPlacement: "session-route",
      initialPath: "/session",
    });

    expect(client.pushedTokens).toEqual(["token-initial-1"]);

    // Navigate to /bbff: session route unmounts
    await navigate("/bbff");

    // Token refreshes while user sits on /bbff
    provider.emit({ accessToken: "token-refreshed-on-bbff" });
    await flushPromises();

    // The route-scoped sync stopped running; refreshed token is NOT pushed
    expect(client.pushedTokens).not.toContain("token-refreshed-on-bbff");
    expect(client.pushedTokens).toEqual(["token-initial-1"]);
  });

  test("(b) PASSES on app-wide sync: keeps running when route changes from session to /bbff", async () => {
    // New app-wide sync owner survives route transitions
    await mountApp({
      client,
      authStatus: "signed_in",
      tokenProvider: provider,
      syncPlacement: "app",
      initialPath: "/session",
    });

    expect(client.pushedTokens).toEqual(["token-initial-1"]);

    // Navigate to /bbff
    await navigate("/bbff");

    // Token refreshes while user is on /bbff
    provider.emit({ accessToken: "token-refreshed-on-bbff" });
    await flushPromises();

    // App-wide sync is still alive and successfully pushes the fresh token
    expect(client.pushedTokens).toEqual([
      "token-initial-1",
      "token-refreshed-on-bbff",
    ]);
  });

  test("(c) clears on sign-out from any screen", async () => {
    await mountApp({
      client,
      authStatus: "signed_in",
      tokenProvider: provider,
      syncPlacement: "app",
      initialPath: "/session",
    });

    expect(client.pushedTokens).toEqual(["token-initial-1"]);
    expect(client.clearedCount).toBe(0);

    // Navigate to /bbff screen
    await navigate("/bbff");

    // Sign out while on /bbff
    provider.emit(null);
    await flushPromises();

    expect(client.clearedCount).toBe(1);
  });

  test("(c) clears on sign-out when authStatus changes to signed_out", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        <MemoryRouter initialEntries={["/session"]}>
          <TestAppShell
            client={client}
            authStatus="signed_in"
            tokenProvider={provider}
            syncPlacement="app"
          />
        </MemoryRouter>,
      );
    });
    await flushPromises();
    expect(client.pushedTokens).toEqual(["token-initial-1"]);
    expect(client.clearedCount).toBe(0);

    // Re-render with signed_out status
    await act(async () => {
      root!.render(
        <MemoryRouter initialEntries={["/session"]}>
          <TestAppShell
            client={client}
            authStatus="signed_out"
            tokenProvider={provider}
            syncPlacement="app"
          />
        </MemoryRouter>,
      );
    });
    await flushPromises();

    expect(client.clearedCount).toBe(1);
  });

  test("(d) never runs twice at once across navigation and re-renders", async () => {
    await mountApp({
      client,
      authStatus: "signed_in",
      tokenProvider: provider,
      syncPlacement: "app",
      initialPath: "/session",
    });

    expect(provider.listeners.size).toBe(1);
    expect(client.pushedTokens).toEqual(["token-initial-1"]);

    // Navigate back and forth between screens
    await navigate("/bbff");
    expect(provider.listeners.size).toBe(1);

    await navigate("/session");
    expect(provider.listeners.size).toBe(1);

    await navigate("/settings");
    expect(provider.listeners.size).toBe(1);

    await navigate("/bbff");
    expect(provider.listeners.size).toBe(1);

    // Emit token update: must only be received and pushed ONCE
    provider.emit({ accessToken: "token-roundtrip" });
    await flushPromises();

    expect(client.pushedTokens).toEqual([
      "token-initial-1",
      "token-roundtrip",
    ]);
  });
});
