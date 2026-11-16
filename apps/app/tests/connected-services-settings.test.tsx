/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "https://desktop.example" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});
const { createRoot } = await import("react-dom/client");
const { default: ConnectedServicesSettings } = await import("../src/react-app/domains/connections/connected-services-settings");
const { createHarnessServerClient } = await import("../src/app/lib/harness-server");
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider");

const summary = (name: string, displayName: string) => ({
  name, displayName, kind: "remote-oauth", reviewed: true, status: "connected", hosts: [`mcp.${name}.example`], lastError: null,
});

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function settled(queryClient: { isFetching: () => number }) {
  while (queryClient.isFetching() > 0) {
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  }
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function renderSettings(connections: Array<ReturnType<typeof summary>>) {
  const calls: Array<{ url: string; method: string }> = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (method === "GET" && url.endsWith("/service-connections")) return Response.json({ connections });
    if (method === "DELETE" && url.includes("/service-connections/")) {
      const name = decodeURIComponent(url.split("/").at(-1) ?? "");
      connections.splice(0, connections.length, ...connections.filter((c) => c.name !== name));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  }) as typeof fetch);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = createHarnessServerClient({ baseUrl: "http://127.0.0.1:4321", token: "tok" });
  await act(async () => root.render(
    <QueryClientProvider client={queryClient}>
      <WorkspaceProvider client={null} harnessServerClient={client} workspaceId="ws" selectedWorkspaceRoot="/fixture">
        <ConnectedServicesSettings />
      </WorkspaceProvider>
    </QueryClientProvider>,
  ));
  await settled(queryClient);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
    fetchSpy.mockRestore();
  });
  return { container, calls, settled: () => settled(queryClient) };
}

describe("connected services settings", () => {
  test("lists the connected services with their hosts", async () => {
    const ui = await renderSettings([summary("linear", "Linear"), summary("notion", "Notion")]);
    const rows = ui.container.querySelectorAll("[data-testid=connected-service-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Linear");
    expect(rows[0]?.textContent).toContain("mcp.linear.example");
    expect(rows[1]?.textContent).toContain("Notion");
  });

  test("Disconnect calls DELETE and removes the row", async () => {
    const ui = await renderSettings([summary("linear", "Linear"), summary("notion", "Notion")]);
    const button = ui.container.querySelectorAll<HTMLButtonElement>("[data-testid=connected-service-disconnect]")[0];
    await act(async () => { button?.click(); });
    await ui.settled();
    expect(ui.calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["http://127.0.0.1:4321/service-connections/linear"]);
    const rows = ui.container.querySelectorAll("[data-testid=connected-service-row]");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Notion");
  });
});
