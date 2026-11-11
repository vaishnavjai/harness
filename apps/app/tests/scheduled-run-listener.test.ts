/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const { useNotificationStore } = await import("../src/react-app/kernel/notification-store");
const { runNotificationAction } = await import("../src/react-app/shell/notification-center");
const listener = await import("../src/react-app/domains/scheduled/scheduled-run-listener");

afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const CURSOR_KEY = "harness.scheduled.notified-until";
type Run = Record<string, any>;

function run(id: string, extra: Run = {}): Run {
  return {
    id, taskId: "sch_1", taskName: "Morning summary", workspaceId: "ws", sessionId: "ses",
    trigger: "schedule", scheduledFor: 1000, startedAt: 1000, finishedAt: 2000, status: "succeeded",
    error: null, summary: "Checked the calendar.", refused: [], ...extra,
  };
}
const clientFor = (runs: () => Run[]) => ({ listScheduledTasks: async () => ({ runs: runs() }) }) as any;
const entries = () => useNotificationStore.getState().notifications;
const scheduledEntry = () => { useNotificationStore.getState().add(listener.scheduledRunNotification(run("p") as any)); return entries()[0]!; };

beforeEach(() => {
  window.localStorage.clear();
  useNotificationStore.setState({ notifications: [] });
});
afterEach(() => {
  window.localStorage.clear();
  useNotificationStore.setState({ notifications: [] });
});

describe("scheduledRunNotification", () => {
  test("a clean success is a success notification that opens the session", () => {
    expect(listener.scheduledRunNotification(run("r1") as any)).toEqual({
      kind: "system", severity: "success", title: "Scheduled: Morning summary", body: "Checked the calendar.",
      action: { type: "open-session", workspaceId: "ws", sessionId: "ses" }, actionLabel: "Open", dedupeKey: "scheduled-run:r1",
    });
  });

  test("a success with refusals warns and lists what was refused", () => {
    const n = listener.scheduledRunNotification(run("r2", { refused: [{ permission: "bash", target: "rm -rf build", reason: "delete" }, { permission: "shop_buy", target: "", reason: "money" }] }) as any);
    expect(n.severity).toBe("warning");
    expect(n.body).toBe("Refused: rm -rf build; shop_buy. Checked the calendar.");
  });

  test("failures are errors and carry the reason", () => {
    for (const status of ["failed", "timed_out", "interrupted"]) {
      const n = listener.scheduledRunNotification(run("r3", { status, error: "Daily limit reached" }) as any);
      expect(n.severity).toBe("error");
      expect(n.body).toBe("Daily limit reached");
    }
  });

  test("a skipped run is informational and has no session to open", () => {
    const n = listener.scheduledRunNotification(run("r4", { status: "skipped", sessionId: null, skippedCount: 2, error: "Skipped: the app was closed" }) as any);
    expect(n.severity).toBe("info");
    expect(n.body).toBe("Skipped 2 runs: the app was closed");
    expect(n.action).toBeUndefined();
  });
});

describe("pollScheduledRuns", () => {
  test("the first poll is silent and only sets the cursor", async () => {
    await listener.pollScheduledRuns(clientFor(() => [run("old", { finishedAt: 5000 })]));
    expect(entries()).toEqual([]);
    expect(window.localStorage.getItem(CURSOR_KEY)).toBe("5000");
  });

  test("a newly finished run becomes one entry, once, oldest first", async () => {
    let runs = [run("old", { finishedAt: 5000 })];
    const client = clientFor(() => runs);
    await listener.pollScheduledRuns(client);
    runs = [
      run("c", { taskName: "Third", finishedAt: 8000 }),
      run("b", { taskName: "Second", finishedAt: 7000, refused: [{ permission: "bash", target: "git push", reason: "publish" }] }),
      run("running", { finishedAt: null, status: "running" }),
      run("old", { finishedAt: 5000 }),
    ];
    await listener.pollScheduledRuns(client);
    await listener.pollScheduledRuns(client);
    expect(entries().map((e) => e.title)).toEqual(["Scheduled: Third", "Scheduled: Second"]);
    const second = entries()[1]!;
    expect(second.body).toContain("Refused: git push.");
    expect(second.action).toEqual({ type: "open-session", workspaceId: "ws", sessionId: "ses" });
    expect(window.localStorage.getItem(CURSOR_KEY)).toBe("8000");
  });

  test("a started run shows one info entry; finishing it turns that same entry into the result, unread", async () => {
    let runs = [run("old", { finishedAt: 5000 })];
    const client = clientFor(() => runs);
    await listener.pollScheduledRuns(client);
    runs = [run("r", { startedAt: 6000, finishedAt: null, status: "running" }), ...runs];
    await listener.pollScheduledRuns(client);
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({ severity: "info", title: "Scheduled: Morning summary", dedupeKey: "scheduled-run:r", action: { type: "open-session", workspaceId: "ws", sessionId: "ses" }, actionLabel: "Open" });
    expect(entries()[0]!.body).toMatch(/^Started \d/);
    await listener.pollScheduledRuns(client);
    expect(entries()).toHaveLength(1);
    useNotificationStore.getState().markAllRead();
    runs = [run("r", { startedAt: 6000, finishedAt: 7000 }), run("old", { finishedAt: 5000 })];
    await listener.pollScheduledRuns(client);
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toMatchObject({ severity: "success", body: "Checked the calendar.", readAt: null, count: 1 });
  });

  test("a run that started and finished between polls only shows the finished entry", async () => {
    let runs = [run("old", { finishedAt: 5000 })];
    const client = clientFor(() => runs);
    await listener.pollScheduledRuns(client);
    runs = [run("r", { startedAt: 6000, finishedAt: 7000 }), ...runs];
    await listener.pollScheduledRuns(client);
    expect(entries().map((e) => e.body)).toEqual(["Checked the calendar."]);
  });

  test("the first poll is silent for started runs too", async () => {
    await listener.pollScheduledRuns(clientFor(() => [run("r", { startedAt: 6000, finishedAt: null, status: "running" })]));
    expect(entries()).toEqual([]);
    expect(window.localStorage.getItem("harness.scheduled.started-until")).toBe("6000");
  });

  test("a skipped run gets no started entry", async () => {
    let runs = [run("old", { finishedAt: 5000 })];
    const client = clientFor(() => runs);
    await listener.pollScheduledRuns(client);
    runs = [run("s", { status: "skipped", sessionId: null, startedAt: 6000, finishedAt: null }), ...runs];
    await listener.pollScheduledRuns(client);
    expect(entries()).toEqual([]);
  });

  test("a Run now run also gets a started entry", async () => {
    let runs = [run("old", { finishedAt: 5000 })];
    const client = clientFor(() => runs);
    await listener.pollScheduledRuns(client);
    runs = [run("m", { trigger: "manual", startedAt: 6000, finishedAt: null, status: "running" }), ...runs];
    await listener.pollScheduledRuns(client);
    expect(entries().map((e) => e.severity)).toEqual(["info"]);
  });

  test("a server that is not there leaves the cursor alone", async () => {
    window.localStorage.setItem(CURSOR_KEY, "100");
    await listener.pollScheduledRuns({ listScheduledTasks: async () => { throw new Error("down"); } } as any);
    expect(entries()).toEqual([]);
    expect(window.localStorage.getItem(CURSOR_KEY)).toBe("100");
  });

  test("polls again when the window gets focus, and stops when told", async () => {
    let runs = [run("old", { finishedAt: 5000 })];
    const stop = listener.startScheduledRunListener(clientFor(() => runs), { intervalMs: 3_600_000 });
    await act(async () => { await Bun.sleep(30); });
    runs = [run("new", { finishedAt: 9000 }), ...runs];
    await act(async () => { window.dispatchEvent(new Event("focus")); await Bun.sleep(30); });
    expect(entries().map((e) => e.title)).toEqual(["Scheduled: Morning summary"]);
    stop();
    runs = [run("later", { finishedAt: 9500 }), ...runs];
    await act(async () => { window.dispatchEvent(new Event("focus")); await Bun.sleep(30); });
    expect(entries()).toHaveLength(1);
  });
});

describe("notification store and action", () => {
  test("keeps an open-session action across a reload and rejects one without ids", () => {
    useNotificationStore.getState().add(listener.scheduledRunNotification(run("p") as any));
    const stored = JSON.parse(window.localStorage.getItem("harness:notifications:v1") ?? "{}");
    expect(stored.state.notifications[0].action).toEqual({ type: "open-session", workspaceId: "ws", sessionId: "ses" });
  });

  test("clicking the action opens the run's session", () => {
    const opened: string[] = [];
    const entry = scheduledEntry();
    runNotificationAction(entry.action!, { navigate: (path) => opened.push(path), reloadEngine: () => {} });
    expect(opened).toEqual(["/workspace/ws/session/ses"]);
  });

  test("rejects a stored open-session action without ids", () => {
    window.localStorage.setItem("harness:notifications:v1", JSON.stringify({
      state: { notifications: [{ id: "n1", kind: "system", severity: "info", title: "x", count: 1, createdAt: Date.now(), updatedAt: Date.now(), readAt: null, action: { type: "open-session", workspaceId: "ws" } }] },
      version: 0,
    }));
    return useNotificationStore.persist.rehydrate()?.then(() => {
      expect(useNotificationStore.getState().notifications[0]?.action).toBeUndefined();
    });
  });
});

describe("the mounted listener", () => {
  const seen: { url: string; auth: string }[] = [];
  const realFetch = globalThis.fetch;
  const setConnection = (port: number, token: string) => {
    window.localStorage.setItem("harness.server.urlOverride", `http://127.0.0.1:${port}`);
    window.localStorage.setItem("harness.server.token", token);
  };
  const stubFetch = async (input: any, init?: any) => {
    seen.push({ url: String(input?.url ?? input), auth: new Headers(init?.headers ?? input?.headers).get("authorization") ?? "" });
    return new Response(JSON.stringify({ runs: [] }), { headers: { "content-type": "application/json" } });
  };
  beforeEach(() => {
    seen.length = 0;
    (window as any).__HARNESS_ELECTRON__ = {};
    globalThis.fetch = stubFetch as any;
    window.fetch = stubFetch as any;
  });
  afterEach(() => {
    delete (window as any).__HARNESS_ELECTRON__;
    globalThis.fetch = realFetch;
    window.fetch = realFetch;
  });

  test("starts polling once the local server publishes its connection after the app has mounted", async () => {
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(document.createElement("div"));
    await act(async () => { root.render(createElement(listener.ScheduledRunListener)); await Bun.sleep(30); });
    expect(seen).toEqual([]);
    setConnection(48123, "tok-a");
    await act(async () => { await Bun.sleep(2_400); });
    expect(seen.some((r) => r.url === "http://127.0.0.1:48123/scheduled-tasks")).toBe(true);
    await act(async () => root.unmount());
  });

  test("a poll that fails because the server moved picks up the new URL and token", async () => {
    setConnection(48123, "tok-a");
    const { resolveScheduledClient } = await import("../src/react-app/domains/scheduled/use-scheduled-client");
    const stale = (await resolveScheduledClient())!;
    globalThis.fetch = window.fetch = (async (input: any, init?: any) => {
      if (String(input?.url ?? input).includes(":48123")) throw new Error("connection refused");
      return stubFetch(input, init);
    }) as any;
    setConnection(48999, "tok-b");
    await listener.withReresolve(stale).listScheduledTasks();
    const last = seen[seen.length - 1]!;
    expect(last.url).toBe("http://127.0.0.1:48999/scheduled-tasks");
    expect(last.auth).toContain("tok-b");
  });
});
