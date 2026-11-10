/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DynamicToolUIPart } from "ai";
import { act } from "react";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "https://desktop.example" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation } = await import("react-router");
const { MessageList } = await import("../src/components/chat/message-list");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { parseScheduledProposal } = await import("../src/components/tools/scheduled-task-proposal");
const { createHarnessServerClient } = await import("../src/app/lib/harness-server");
const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider");

const createProposal = {
  ok: true,
  kind: "scheduled-task-proposal",
  proposalId: "stp_card_1",
  proposal: {
    action: "create",
    name: "Morning summary",
    prompt: "Check my calendar and summarise my day.",
    schedule: { kind: "weekly", days: ["mon", "tue", "wed", "thu", "fri"], time: "08:00" },
  },
  preview: { summary: "Every weekday at 8:00 AM", nextRuns: [Date.UTC(2026, 10, 16, 13), Date.UTC(2026, 10, 17, 13), Date.UTC(2026, 10, 18, 13)] },
  sourceSessionId: "ses_src",
  note: "Nothing changed yet; the person must click Save on the card.",
};

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

/** The local server: GET returns `state`, a proposal POST answers `post`. */
function fakeServer(state: Record<string, unknown>, post: () => Response = () => Response.json({ state: "saved", taskId: "sch_1" })) {
  calls = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/scheduled-tasks") && method === "GET") {
      return Response.json({ timeZone: "UTC", limits: { maxActive: 20, minIntervalMinutes: 15 }, tasks: [], runs: [], decisions: {}, ...state });
    }
    if (url.includes("/scheduled-tasks/proposals/") && method === "POST") return post();
    throw new Error(`Unexpected request: ${method} ${url}`);
  }) as typeof fetch);
  cleanups.push(() => fetchSpy.mockRestore());
}

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

async function renderCard(output: unknown) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const part: DynamicToolUIPart = {
    type: "dynamic-tool", toolName: "harness_schedule_propose", toolCallId: "call_1", state: "output-available",
    input: {}, output: typeof output === "string" ? output : JSON.stringify(output),
  };
  const noop = () => {};
  const client = createHarnessServerClient({ baseUrl: "http://127.0.0.1:4321", token: "tok" });
  await act(async () => root.render(
    <PlatformProvider value={createDefaultPlatform()}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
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
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </PlatformProvider>,
  ));
  cleanups.push(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
  });
  const card = () => container.querySelector<HTMLElement>("[data-scheduled-proposal]");
  const button = (name: "save" | "cancel") => container.querySelector<HTMLButtonElement>(`[data-${name}-scheduled]`);
  const click = (el: HTMLElement | null) => act(async () => { el?.click(); });
  return { container, card, button, click };
}

describe("scheduled task proposal card", () => {
  test("shows what would be saved, and saves only on a click", async () => {
    fakeServer({});
    const ui = await renderCard(createProposal);
    expect(ui.card()?.dataset.state).toBe("pending");
    expect(ui.container.querySelector('[data-capability-call="harness_schedule_propose"]')).toBeNull();
    expect(ui.container.textContent).toContain("Morning summary");
    expect(ui.container.textContent).toContain("Check my calendar and summarise my day.");
    expect(ui.container.textContent).toContain("Every weekday at 8:00 AM");
    expect(ui.container.querySelectorAll("[data-next-run]")).toHaveLength(3);
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);

    await ui.click(ui.button("save"));
    expect(calls.filter((c) => c.method === "POST")).toEqual([{
      url: "http://127.0.0.1:4321/scheduled-tasks/proposals/stp_card_1",
      method: "POST",
      body: { decision: "save", proposal: createProposal.proposal, workspaceId: "origin-workspace", sourceSessionId: "ses_src" },
    }]);
    expect(ui.card()?.dataset.state).toBe("saved");
    expect(ui.button("save")).toBeNull();
    const open = ui.container.querySelector<HTMLButtonElement>("[data-open-scheduled]");
    expect(open).not.toBeNull();
    await ui.click(open);
    expect(ui.container.querySelector('[data-testid="where"]')?.textContent).toBe("/scheduled");
  });

  test("cancel records the decision and removes the buttons", async () => {
    fakeServer({}, () => Response.json({ state: "cancelled" }));
    const ui = await renderCard(createProposal);
    await ui.click(ui.button("cancel"));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ decision: "cancel" });
    expect(ui.card()?.dataset.state).toBe("cancelled");
    expect(ui.button("save")).toBeNull();
    expect(ui.button("cancel")).toBeNull();
  });

  test("a recorded decision shows as saved with no buttons, even after a reload", async () => {
    fakeServer({ decisions: { stp_card_1: { state: "saved", taskId: "sch_1" } } });
    const ui = await renderCard(createProposal);
    expect(ui.card()?.dataset.state).toBe("saved");
    expect(ui.button("save")).toBeNull();
    expect(ui.button("cancel")).toBeNull();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  test("a refused save shows the reason and keeps Save available", async () => {
    fakeServer({}, () => Response.json({ code: "too_many_tasks", message: "You can have at most 20 active scheduled tasks." }, { status: 409 }));
    const ui = await renderCard(createProposal);
    await ui.click(ui.button("save"));
    expect(ui.card()?.dataset.state).toBe("error");
    expect(ui.container.textContent).toContain("You can have at most 20 active scheduled tasks.");
    expect(ui.button("save")?.disabled).toBe(false);
    expect(ui.button("cancel")?.disabled).toBe(false);
  });

  test("a change to a task that no longer exists cannot be saved", async () => {
    fakeServer({ tasks: [] });
    const ui = await renderCard({ ...createProposal, proposalId: "stp_card_2", proposal: { action: "delete", taskId: "sch_gone" }, preview: {} });
    expect(ui.card()?.dataset.state).toBe("error");
    expect(ui.container.textContent).toContain("This task no longer exists");
    expect(ui.button("save")?.disabled).toBe(true);
  });

  test("names the task and says a delete cannot be undone", async () => {
    fakeServer({ tasks: [{ id: "sch_1", name: "Weekly report", prompt: "x", paused: false, done: false, nextRuns: [], summary: "Every day", state: "idle" }] });
    const ui = await renderCard({ ...createProposal, proposalId: "stp_card_3", proposal: { action: "delete", taskId: "sch_1" }, preview: {} });
    expect(ui.container.textContent).toContain("Weekly report");
    expect(ui.container.textContent).toContain("cannot be undone");
    expect(ui.card()?.dataset.state).toBe("pending");
  });
});

describe("parseScheduledProposal", () => {
  test("reads a proposal from a string or an object and ignores everything else", () => {
    expect(parseScheduledProposal(createProposal)?.proposalId).toBe("stp_card_1");
    expect(parseScheduledProposal(JSON.stringify(createProposal))?.proposal.name).toBe("Morning summary");
    expect(parseScheduledProposal({ ...createProposal, ok: false })).toBeNull();
    expect(parseScheduledProposal({ ...createProposal, kind: "other" })).toBeNull();
    expect(parseScheduledProposal({ ...createProposal, proposal: { action: "create", name: "x" } })).toBeNull();
    expect(parseScheduledProposal("not json")).toBeNull();
    expect(parseScheduledProposal(null)).toBeNull();
  });
});
