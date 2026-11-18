/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { DynamicToolUIPart } from "ai";
import { act, useMemo } from "react";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "https://desktop.example" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});
const { serviceConnectionLabels } = await import("@harness/types/service-connection");
const { createRoot } = await import("react-dom/client");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { MemoryRouter } = await import("react-router");
const { MessageList } = await import("../src/components/chat/message-list");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { createHarnessServerClient } = await import("../src/app/lib/harness-server");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider");
const { getReactQueryClient } = await import("../src/react-app/infra/query-client");
const { HarnessControlProvider, useControlAction, useHarnessControl } = await import("../src/react-app/shell/control/control-provider");
const { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest, __disposeWorkspaceSessionSyncForTest } =
  await import("../src/react-app/domains/session/sync/session-sync");

const oauthCandidate = {
  source: "reviewed", catalogId: "linear", name: "Linear", connectionName: "linear", icon: "linear",
  kind: "remote-oauth", reviewed: true, capabilities: "Read and update issues and projects",
  hosts: ["mcp.linear.app"], url: "https://mcp.linear.app/mcp",
};
const registryCandidate = {
  source: "registry", name: "Acme Notes", connectionName: "acme-notes", kind: "remote-oauth", reviewed: false,
  capabilities: "Notes", hosts: ["mcp.acme.example"], url: "https://mcp.acme.example/mcp", publisher: "acme",
};
const keyCandidate = {
  source: "reviewed", catalogId: "github", name: "GitHub", connectionName: "github", kind: "remote-key", reviewed: true,
  capabilities: "Repositories and pull requests", hosts: ["api.githubcopilot.com"], url: "https://api.githubcopilot.com/mcp/",
  keyHelpUrl: "https://github.com/settings/tokens", keyLabel: "Personal access token",
};
const browserCandidate = {
  source: "reviewed", catalogId: "gmail", name: "Gmail", connectionName: "gmail", kind: "browser-fallback", reviewed: true,
  capabilities: "Your mail, in the built-in browser", hosts: ["mail.google.com"], siteUrl: "https://mail.google.com/",
};
const programCandidate = {
  source: "reviewed", catalogId: "fake-local", name: "Fake Local", connectionName: "fake-local", kind: "local-program", reviewed: true,
  capabilities: "Runs on this PC.", hosts: ["api.example.com"], program: { runtime: "npx", args: ["-y", "@example/fake-mcp@1.2.3"] },
};
const proposal = (...candidates: unknown[]) => ({
  ok: true, kind: "service-connection-proposal", proposalId: "scp_card1", candidates, sourceSessionId: "ses_src",
  note: "Nothing is connected yet; the person must click Connect on the card.",
});
const connected = (name: string, displayName: string) => ({
  name, displayName, kind: "remote-oauth", reviewed: true, status: "connected", hosts: ["mcp.linear.app"], lastError: null,
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
let connections: Array<Record<string, unknown>> = [];
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
  getReactQueryClient().clear();
});

function fakeServer(post: () => Response = () => Response.json({ name: "linear", status: "connected" })) {
  calls = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/service-connections") && method === "GET") return Response.json({ connections });
    if (url.endsWith("/service-connections") && method === "POST") return post();
    throw new Error(`Unexpected request: ${method} ${url}`);
  }) as typeof fetch);
  cleanups.push(() => fetchSpy.mockRestore());
}

/** Lets every in-flight query finish, so assertions see what the person would see. */
async function settled() {
  while (getReactQueryClient().isFetching() > 0) {
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  }
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const gets = () => calls.filter((c) => c.method === "GET").length;
const posts = () => calls.filter((c) => c.method === "POST");

function BrowserOpenUrl({ opened, ran }: { opened: unknown[]; ran: PromiseWithResolvers<void> }) {
  const action = useMemo(() => ({
    id: "browser.open_url", label: "Open URL in built-in browser", sideEffect: "navigation" as const,
    execute: (args: unknown) => { opened.push(args); ran.resolve(); return { ok: true }; },
  }), [opened, ran]);
  useControlAction(action);
  return null;
}

function ControlActionIds({ into }: { into: string[] }) {
  const control = useHarnessControl();
  into.splice(0, into.length, ...(control?.actions.map((a) => a.id) ?? []));
  return null;
}

async function renderCard(output: unknown) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const opened: string[] = [];
  const browserOpened: unknown[] = [];
  const browserRan = Promise.withResolvers<void>();
  const actionIds: string[] = [];
  const part: DynamicToolUIPart = {
    type: "dynamic-tool", toolName: "harness_connect_propose", toolCallId: "call_1", state: "output-available",
    input: {}, output: JSON.stringify(output),
  };
  const noop = () => {};
  const client = createHarnessServerClient({ baseUrl: "http://127.0.0.1:4321", token: "tok" });
  const platform = { ...createDefaultPlatform(), openLink: (url: string) => { opened.push(url); } };
  await act(async () => root.render(
    <PlatformProvider value={platform}>
      <QueryClientProvider client={getReactQueryClient()}>
        <MemoryRouter>
          <HarnessControlProvider>
            <BrowserOpenUrl opened={browserOpened} ran={browserRan} />
            <ControlActionIds into={actionIds} />
            <WorkspaceProvider client={null} harnessServerClient={client} workspaceId="origin-workspace" selectedWorkspaceRoot="/fixture">
              <MessageListProvider
                workspaceId="origin-workspace" sessionId="ses_src" showThinking={false} developerMode={false}
                displaySuggestions={false} providerConnectedCount={1} dispatchAction={noop} setPrompt={noop}
                onRevertToUserMessage={noop} onForkAtMessage={noop} onEditUserMessage={noop}
                onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}}
              >
                <MessageList messages={[{ id: "m1", role: "assistant", parts: [part] }]} status="ready" />
              </MessageListProvider>
            </WorkspaceProvider>
          </HarnessControlProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </PlatformProvider>,
  ));
  await settled();
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const row = (name: string) => container.querySelector<HTMLElement>(`[data-service-candidate="${name}"]`);
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => container.querySelector<T>(selector);
  const click = async (target: HTMLElement | null) => {
    await act(async () => { target?.click(); });
    await settled();
  };
  const type = (input: HTMLInputElement | null, value: string) => act(async () => {
    if (!input) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { container, row, el, click, type, opened, browserOpened, browserRan: browserRan.promise, actionIds };
}

async function changed(name: string, status: "connected" | "failed" | "removed") {
  const input = { workspaceId: "origin-workspace", baseUrl: "http://localhost/opencode", harnessToken: "tok" };
  const cleanup = __createWorkspaceSessionSyncForTest(input);
  cleanups.push(() => { cleanup(); __disposeWorkspaceSessionSyncForTest(input); });
  await act(async () => {
    __applySessionSyncEventForTest(input, { type: "harness.service_connections.changed", properties: { name, status } });
  });
  await settled();
}

describe("service connection card", () => {
  test("shows the service, what it can do and where it connects, and connects nothing until clicked", async () => {
    connections = [];
    fakeServer();
    const ui = await renderCard(proposal(oauthCandidate));
    const row = ui.row("linear");
    expect(row?.dataset.state).toBe("idle");
    expect(row?.querySelector("[data-service-icon]")).not.toBeNull();
    expect(row?.textContent).toContain("Linear");
    expect(row?.textContent).toContain("Read and update issues and projects");
    expect(row?.textContent).toContain("mcp.linear.app");
    expect(row?.textContent).toContain("Reviewed by BBFF");
    expect(ui.el("[data-connect-service]")).not.toBeNull();
    expect(ui.el("[data-dismiss-services]")).not.toBeNull();
    expect(posts()).toEqual([]);
  });

  test("a registry candidate says it is not reviewed", async () => {
    connections = [];
    fakeServer();
    const ui = await renderCard(proposal(registryCandidate));
    expect(ui.row("acme-notes")?.textContent).toContain("Not reviewed by BBFF");
    expect(ui.row("acme-notes")?.textContent).not.toContain("Reviewed by BBFF");
  });

  test("a key service asks for the key in a masked field, sends it only to the connect route, clears it, and Enter does nothing", async () => {
    connections = [];
    const secret = "ghp_cardsecret123";
    fakeServer(() => Response.json({ name: "github", status: "connected" }));
    const ui = await renderCard(proposal(keyCandidate));
    const input = ui.el<HTMLInputElement>("input[type=password]");
    expect(input).not.toBeNull();
    expect(ui.container.querySelectorAll("input")).toHaveLength(1);
    expect(ui.el("form")).toBeNull();
    expect(ui.el<HTMLAnchorElement>("a[data-key-help]")?.getAttribute("href")).toBe("https://github.com/settings/tokens");
    expect(ui.el<HTMLButtonElement>("[data-connect-service]")?.disabled).toBe(true);

    await ui.type(input, secret);
    await act(async () => { input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(posts()).toEqual([]);

    await ui.click(ui.el("[data-connect-service]"));
    expect(posts()).toHaveLength(1);
    expect((posts()[0]?.body as { apiKey?: string }).apiKey).toBe(secret);
    expect(calls.filter((c) => c.method !== "POST").every((c) => !JSON.stringify(c.body ?? "").includes(secret))).toBe(true);
    expect(ui.container.textContent).not.toContain(secret);
    expect(Array.from(ui.container.querySelectorAll("input")).every((i) => !i.value.includes(secret))).toBe(true);
    expect(ui.container.innerHTML).not.toContain(secret);
  });

  test("sign-in opens the authorize link, waits without polling, turns Connected on the changed event, and reports a failed sign-in", async () => {
    connections = [];
    fakeServer(() => {
      connections = [{ ...connected("linear", "Linear"), status: "needs_auth" }];
      return Response.json({ name: "linear", status: "needs_auth", authorizeUrl: "https://auth.example/authorize?x=1" });
    });
    const ui = await renderCard(proposal(oauthCandidate));
    await ui.click(ui.el("[data-connect-service]"));
    expect(ui.opened).toEqual(["https://auth.example/authorize?x=1"]);
    expect(ui.row("linear")?.dataset.state).toBe("waiting");
    expect(posts()[0]?.body).toMatchObject({ candidate: { connectionName: "linear" }, workspaceId: "origin-workspace", sourceSessionId: "ses_src" });
    const readsWhileWaiting = gets();

    connections = [];
    await changed("linear", "failed");
    expect(gets()).toBe(readsWhileWaiting + 1);
    expect(ui.row("linear")?.dataset.state).toBe("error");
    expect(ui.el("[role=alert]")).not.toBeNull();

    await ui.click(ui.el("[data-connect-service]"));
    expect(ui.row("linear")?.dataset.state).toBe("waiting");
    connections = [connected("linear", "Linear")];
    await changed("linear", "connected");
    expect(ui.row("linear")?.dataset.state).toBe("connected");
    expect(ui.row("linear")?.textContent).toContain("Connected");
    expect(ui.el("[data-connect-service]")).toBeNull();
  });

  test("a browser-only service opens the site through browser.open_url and I'm signed in tells the server", async () => {
    connections = [];
    fakeServer(() => Response.json({ name: "gmail", status: "signed_in" }));
    const ui = await renderCard(proposal(browserCandidate));
    expect(ui.el("[data-connect-service]")).toBeNull();
    expect(ui.el("[data-open-site]")?.textContent).toBe(serviceConnectionLabels.open(browserCandidate.name));
    expect(ui.el("[data-signed-in]")?.textContent).toBe(serviceConnectionLabels.signedIn);
    await act(async () => { ui.el("[data-open-site]")?.click(); await ui.browserRan; });
    expect(ui.browserOpened).toEqual([{ url: "https://mail.google.com/" }]);
    expect(posts()).toEqual([]);
    await ui.click(ui.el("[data-signed-in]"));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]?.body).toMatchObject({ candidate: { connectionName: "gmail", kind: "browser-fallback" } });
    expect(ui.row("gmail")?.dataset.state).toBe("signed_in");
  });

  test("Not now makes no server call", async () => {
    connections = [];
    fakeServer();
    const ui = await renderCard(proposal(oauthCandidate, registryCandidate));
    await ui.click(ui.el("[data-dismiss-services]"));
    expect(posts()).toEqual([]);
    expect(ui.el("[data-service-proposal]")?.dataset.state).toBe("dismissed");
    expect(ui.el("[data-connect-service]")).toBeNull();
  });

  test("a service that is already connected renders Connected on mount", async () => {
    connections = [connected("linear", "Linear")];
    fakeServer();
    const ui = await renderCard(proposal(oauthCandidate));
    expect(ui.row("linear")?.dataset.state).toBe("connected");
    expect(ui.el("[data-connect-service]")).toBeNull();
    expect(posts()).toEqual([]);
  });

  test("a local program says it runs a program on this PC and shows the command", async () => {
    connections = [];
    fakeServer(() => Response.json({ name: "fake-local", status: "connected" }));
    const ui = await renderCard(proposal(programCandidate));
    expect(ui.row("fake-local")?.textContent).toContain("Runs a program on this PC (npx -y @example/fake-mcp@1.2.3)");
    expect(ui.row("fake-local")?.textContent).not.toContain("Connects to");
    expect(posts()).toEqual([]);
  });

  test("the card registers no control action", async () => {
    connections = [];
    fakeServer();
    const ui = await renderCard(proposal(oauthCandidate));
    expect(ui.actionIds).toEqual(["browser.open_url"]);
  });
});
