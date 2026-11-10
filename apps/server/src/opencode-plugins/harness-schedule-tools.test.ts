import { afterEach, describe, expect, test } from "bun:test";

import { HarnessExtensionsPreview } from "./harness-extensions-preview.js";

const originalUrl = process.env.HARNESS_SERVER_URL;
const originalToken = process.env.HARNESS_SERVER_TOKEN;
const stops: Array<() => void> = [];

afterEach(() => {
  while (stops.length) stops.pop()?.();
  for (const [key, value] of [["HARNESS_SERVER_URL", originalUrl], ["HARNESS_SERVER_TOKEN", originalToken]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** A stand-in Harness server that records the requests the tools make. */
function fakeHarnessServer(payload: unknown) {
  const requests: Array<{ method: string; pathname: string; authorization: string | null }> = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requests.push({ method: request.method, pathname: url.pathname, authorization: request.headers.get("authorization") });
      return url.pathname === "/scheduled-tasks" ? Response.json(payload) : Response.json({ message: "no" }, { status: 404 });
    },
  });
  stops.push(() => server.stop(true));
  process.env.HARNESS_SERVER_URL = `http://127.0.0.1:${server.port}`;
  process.env.HARNESS_SERVER_TOKEN = "test-token";
  return requests;
}

type Tool = { execute: (args: unknown, context?: unknown) => Promise<string> };
async function tools() {
  const plugin = await HarnessExtensionsPreview();
  return plugin.tool as unknown as Record<string, Tool>;
}
const propose = async (args: unknown, context: unknown = { sessionID: "ses_src" }) =>
  JSON.parse(await (await tools()).harness_schedule_propose!.execute(args, context));

describe("harness_schedule_propose", () => {
  test("returns a proposal with a summary and three next runs, and changes nothing", async () => {
    const result = await propose({
      action: "create",
      name: "  Morning summary ",
      prompt: "Summarise my day",
      schedule: { kind: "weekly", days: ["mon", "tue", "wed", "thu", "fri"], time: "08:00" },
    });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("scheduled-task-proposal");
    expect(result.proposalId).toMatch(/^stp_[0-9a-f-]{36}$/);
    expect(result.proposal.name).toBe("Morning summary");
    expect(result.preview.summary).toBe("Every weekday at 8:00 AM");
    expect(result.preview.nextRuns).toHaveLength(3);
    expect(result.preview.nextRuns[0]).toBeGreaterThan(Date.now());
    expect(result.sourceSessionId).toBe("ses_src");
    expect(result.note).toContain("Nothing changed yet");
  });

  test("previews an interval from its first run, one interval from now", async () => {
    const result = await propose({ action: "create", name: "Poll", prompt: "Check", schedule: { kind: "interval", everyMinutes: 30 } });
    expect(result.ok).toBe(true);
    expect(result.preview.nextRuns[0] - Date.now()).toBeGreaterThan(29 * 60_000);
  });

  test("rejects what the scheduler would refuse", async () => {
    const tooOften = await propose({ action: "create", name: "Fast", prompt: "x", schedule: { kind: "interval", everyMinutes: 10 } });
    expect(tooOften.ok).toBe(false);
    expect(tooOften.issues.length).toBeGreaterThan(0);
    const past = await propose({ action: "create", name: "Past", prompt: "x", schedule: { kind: "once", at: "2020-01-01T09:00" } });
    expect(past).toMatchObject({ ok: false });
    expect(past.error).toContain("already passed");
    const noId = await propose({ action: "update", name: "New name" });
    expect(noId.ok).toBe(false);
    expect(await propose({ action: "create", name: "No schedule", prompt: "x" })).toMatchObject({ ok: false });
  });

  test("is not available inside a scheduled run", async () => {
    const result = await propose({ action: "pause", taskId: "sch_1" }, { sessionID: "ses_run", agent: "harness-scheduled" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("scheduled run");
  });

  test("proposes pause, resume and delete by task id", async () => {
    for (const action of ["pause", "resume", "delete"]) {
      expect((await propose({ action, taskId: "sch_1" })).ok).toBe(true);
    }
  });
});

describe("harness_schedule_list", () => {
  test("reads the tasks from the local server with the bearer token", async () => {
    const next = Date.UTC(2026, 10, 11, 14, 0);
    const requests = fakeHarnessServer({
      timeZone: "America/New_York",
      tasks: [{ id: "sch_1", name: "Morning summary", prompt: "Summarise my day", summary: "Every day at 9:00 AM", paused: false, done: false, nextRuns: [next], state: "idle", workspaceId: "ws_1", model: null }],
    });
    const result = JSON.parse(await (await tools()).harness_schedule_list!.execute({}));
    expect(requests).toEqual([{ method: "GET", pathname: "/scheduled-tasks", authorization: "Bearer test-token" }]);
    expect(result).toEqual({
      ok: true,
      timeZone: "America/New_York",
      tasks: [{ id: "sch_1", name: "Morning summary", prompt: "Summarise my day", summary: "Every day at 9:00 AM", paused: false, done: false, nextRuns: ["2026-11-11 09:00"] }],
    });
  });

  test("reports a failure instead of throwing", async () => {
    process.env.HARNESS_SERVER_URL = "http://127.0.0.1:1";
    process.env.HARNESS_SERVER_TOKEN = "test-token";
    const result = JSON.parse(await (await tools()).harness_schedule_list!.execute({}));
    expect(result.ok).toBe(false);
  });
});
