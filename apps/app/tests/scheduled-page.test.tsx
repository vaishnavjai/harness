/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// The registry only lists features in BBFF builds.
mock.module("../src/app/lib/bbff-mode", () => ({ isBbffManagedBuild: () => true }));
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ScheduledPage } = await import("../src/react-app/domains/scheduled/scheduled-page");
const features = await import("../src/react-app/shell/bbff-features");
const { scheduledFeature } = await import("../src/react-app/shell/features/scheduled");

afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const T0 = Date.UTC(2026, 10, 16, 13);
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Task ${id}`, prompt: "Do the thing", schedule: { kind: "daily", time: "08:00" }, workspaceId: "ws_1",
  sourceSessionId: null, model: null, paused: false, done: false, nextRunAt: T0, createdAt: 1, updatedAt: 1,
  summary: "Every weekday at 8:00 AM", nextRuns: [T0, T0 + 86_400_000, T0 + 2 * 86_400_000], state: "idle", lastRun: null, ...extra,
});
const lastRun = {
  id: "run_1", taskId: "sch_1", taskName: "Task sch_1", workspaceId: "ws_1", sessionId: "ses_9", trigger: "schedule",
  scheduledFor: T0, startedAt: T0, finishedAt: T0 + 60_000, status: "succeeded", error: null, summary: "Done.", refused: [],
};

function fakeClient(tasks: unknown[]) {
  const calls: string[] = [];
  const client = {
    listScheduledTasks: async () => { calls.push("list"); return { timeZone: "UTC", limits: { maxActive: 20, minIntervalMinutes: 15 }, tasks, runs: [], decisions: {} }; },
    runScheduledTask: async (id: string) => { calls.push(`run:${id}`); return { queued: true }; },
    setScheduledTaskPaused: async (id: string, paused: boolean) => { calls.push(`pause:${id}:${paused}`); return tasks[0]; },
    deleteScheduledTask: async (id: string) => { calls.push(`delete:${id}`); },
  };
  return { client: client as any, calls };
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

async function mount(tasks: unknown[], path = "/scheduled") {
  const { client, calls } = fakeClient(tasks);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/scheduled/*" element={<ScheduledPage client={client} />} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  await act(async () => { await Bun.sleep(20); });
  cleanups.push(async () => { await act(async () => root.unmount()); queryClient.clear(); container.remove(); });
  const q = (sel: string) => container.querySelector<HTMLElement>(sel);
  const all = (sel: string) => [...container.querySelectorAll<HTMLElement>(sel)];
  const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement | null)?.click(); await Bun.sleep(20); }); };
  return { container, calls, q, all, click };
}

describe("Scheduled page, Tasks tab", () => {
  test("shows each task with its plain-words schedule, three next times and its last run", async () => {
    const ui = await mount([task("sch_1", { lastRun }), task("sch_2", { paused: true, nextRuns: [], lastRun: null })]);
    const rows = ui.all('[data-testid="scheduled-task-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("Task sch_1");
    expect(rows[0]!.textContent).toContain("Every weekday at 8:00 AM");
    expect(rows[0]!.querySelectorAll("[data-next-run]")).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("Active");
    expect(rows[0]!.textContent).toContain("Last run");
    expect(rows[0]!.textContent).toContain("Succeeded");
    expect(rows[1]!.textContent).toContain("Paused");
    expect(rows[1]!.textContent).toContain("No runs yet");
    await ui.click(rows[0]!.querySelector('[data-testid="scheduled-open-run"]'));
    expect(ui.q('[data-testid="where"]')?.textContent).toBe("/workspace/ws_1/session/ses_9");
  });

  test("Run now, Pause and Delete call the routes, and Delete asks first", async () => {
    const ui = await mount([task("sch_1")]);
    await ui.click(ui.q('[data-testid="scheduled-run-now"]'));
    expect(ui.calls).toContain("run:sch_1");
    await ui.click(ui.q('[data-testid="scheduled-pause"]'));
    expect(ui.calls).toContain("pause:sch_1:true");

    await ui.click(ui.q('[data-testid="scheduled-delete"]'));
    expect(ui.calls.some((c) => c.startsWith("delete"))).toBe(false);
    const confirm = [...document.body.querySelectorAll<HTMLElement>("button")].find((b) => /^Delete$/.test(b.textContent?.trim() ?? "") && !b.dataset.testid);
    expect(confirm).toBeTruthy();
    await ui.click(confirm);
    expect(ui.calls).toContain("delete:sch_1");
  });

  test("a paused task offers Resume", async () => {
    const ui = await mount([task("sch_1", { paused: true, nextRuns: [] })]);
    await ui.click(ui.q('[data-testid="scheduled-pause"]'));
    expect(ui.calls).toContain("pause:sch_1:false");
  });

  test("an empty list gives an example request", async () => {
    const ui = await mount([]);
    expect(ui.q('[data-testid="scheduled-empty"]')?.textContent).toContain("every weekday at 8am");
  });
});

describe("Scheduled page, Reminders tab and registry", () => {
  test("the Reminders tab shows the reminders page content, and the toggle switches tabs", async () => {
    const ui = await mount([task("sch_1")], "/scheduled/reminders");
    expect(ui.q('[data-testid="bbff-reminders-page"]')).not.toBeNull();
    expect(ui.q('[data-testid="scheduled-task-row"]')).toBeNull();
    const tasksTab = ui.all('[role="radio"]').find((b) => b.textContent === "Tasks");
    await ui.click(tasksTab);
    expect(ui.q('[data-testid="where"]')?.textContent).toBe("/scheduled");
  });

  test("the feature takes the Reminders slot and /reminders redirects to the Reminders tab", async () => {
    expect(scheduledFeature.path).toBe("/scheduled");
    expect(scheduledFeature.titleKey).toBe("bbff_feature.scheduled.title");
    const ids = features.listBbffFeatures().map((f) => f.id);
    expect(ids).toContain("scheduled");
    expect(ids).not.toContain("reminders");
    expect(ids.indexOf("personas") + 1).toBe(ids.indexOf("scheduled"));

    const redirects = features.bbffFeatureRedirects();
    expect(redirects).toEqual(expect.arrayContaining([{ from: "/reminders", to: "/scheduled/reminders" }]));
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => root.render(
      <MemoryRouter initialEntries={["/reminders"]}>
        <Routes>
          {redirects.map((r) => <Route key={r.from} path={`${r.from}/*`} element={<Navigate to={r.to} replace />} />)}
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>,
    ));
    expect(container.querySelector('[data-testid="where"]')?.textContent).toBe("/scheduled/reminders");
    await act(async () => root.unmount());
    container.remove();
  });
});

const { Navigate } = await import("react-router");
