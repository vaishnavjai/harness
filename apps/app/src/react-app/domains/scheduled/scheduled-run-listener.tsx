/** @jsxImportSource react */
import { useEffect } from "react";

import type { HarnessServerClient, ScheduledRun } from "../../../app/lib/harness-server";
import type { NotificationInput } from "../../kernel/notification-store";
import { isDesktopRuntime } from "../../../app/utils";
import { notifyEvent } from "../../shell/notifications";
import { resolveScheduledClient, useScheduledClient } from "./use-scheduled-client";

const CURSOR_KEY = "harness.scheduled.notified-until";
const STARTED_KEY = "harness.scheduled.started-until";
const POLL_MS = 30_000;

type RunsClient = Pick<HarnessServerClient, "listScheduledTasks">;

function readCursor(key = CURSOR_KEY): number | null {
  try {
    const value = Number(window.localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeCursor(at: number, key = CURSOR_KEY): void {
  try {
    window.localStorage.setItem(key, String(Math.floor(at)));
  } catch {
    // storage unavailable: the next poll just notifies again
  }
}

/** The bell entry for a finished run. */
export function scheduledRunNotification(run: ScheduledRun): NotificationInput {
  const refused = run.refused.map((r) => r.target || r.permission);
  let severity: NotificationInput["severity"] = "success";
  let body: string;
  if (run.status === "skipped") {
    const n = run.skippedCount ?? 1;
    severity = "info";
    body = `Skipped ${n} ${n === 1 ? "run" : "runs"}: the app was closed`;
  } else if (run.status === "succeeded") {
    if (refused.length) severity = "warning";
    body = `${refused.length ? `Refused: ${refused.join("; ")}. ` : ""}${run.summary ?? "Finished."}`;
  } else {
    severity = "error";
    body = run.error ?? "The run did not finish.";
  }
  return {
    kind: "system",
    severity,
    title: `Scheduled: ${run.taskName}`,
    body,
    dedupeKey: `scheduled-run:${run.id}`,
    ...(run.sessionId ? { action: { type: "open-session" as const, workspaceId: run.workspaceId, sessionId: run.sessionId }, actionLabel: "Open" } : {}),
  };
}

/** The bell entry for a run that just started; the finished entry later replaces it (same dedupe key). */
function startedNotification(run: ScheduledRun & { startedAt: number }): NotificationInput {
  const time = new Date(run.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return { ...scheduledRunNotification(run), severity: "info", body: `Started ${time}` };
}

/** One poll: notify each run that started or finished since the last one. The first poll only sets the cursor. */
export async function pollScheduledRuns(client: RunsClient): Promise<void> {
  let runs: ScheduledRun[];
  try {
    runs = (await client.listScheduledTasks()).runs;
  } catch {
    return;
  }
  const finished = runs.filter((run) => run.finishedAt !== null);
  const newest = Math.max(0, ...finished.map((run) => run.finishedAt as number));
  const live = runs.filter((run): run is ScheduledRun & { startedAt: number } => run.status !== "skipped" && run.startedAt !== null);
  const newestStarted = Math.max(0, ...live.map((run) => run.startedAt));
  const cursor = readCursor();
  const startedCursor = readCursor(STARTED_KEY);
  if (cursor === null) {
    writeCursor(newest || Date.now());
    writeCursor(newestStarted || Date.now(), STARTED_KEY);
    return;
  }
  if (startedCursor !== null) {
    const done = new Set(finished.filter((run) => (run.finishedAt as number) > cursor).map((run) => run.id));
    const started = live.filter((run) => run.startedAt > startedCursor && !done.has(run.id)).sort((a, b) => a.startedAt - b.startedAt);
    for (const run of started) notifyEvent(startedNotification(run));
  }
  if (newestStarted > (startedCursor ?? 0)) writeCursor(newestStarted, STARTED_KEY);
  const fresh = finished.filter((run) => (run.finishedAt as number) > cursor).sort((a, b) => (a.finishedAt as number) - (b.finishedAt as number));
  for (const run of fresh) notifyEvent({ ...scheduledRunNotification(run), replace: true });
  if (fresh.length) writeCursor(newest);
}

export function startScheduledRunListener(client: RunsClient, options: { intervalMs?: number } = {}): () => void {
  const poll = () => void pollScheduledRuns(client);
  poll();
  const timer = setInterval(poll, options.intervalMs ?? POLL_MS);
  window.addEventListener("focus", poll);
  return () => {
    clearInterval(timer);
    window.removeEventListener("focus", poll);
  };
}

/** The desktop server can come back on a new URL or token; after a failed poll, look the connection up again once. */
export function withReresolve(client: RunsClient): RunsClient {
  let current = client;
  return {
    listScheduledTasks: async (...args) => {
      try {
        return await current.listScheduledTasks(...args);
      } catch (error) {
        const fresh = await resolveScheduledClient().catch(() => null);
        if (!fresh) throw error;
        current = fresh;
        return current.listScheduledTasks(...args);
      }
    },
  };
}

/** Mounted once at the app level. Renders nothing; puts finished scheduled runs in the bell. */
export function ScheduledRunListener() {
  const client = useScheduledClient();
  // Only the desktop app runs scheduled tasks.
  useEffect(() => (client && isDesktopRuntime() ? startScheduledRunListener(withReresolve(client)) : undefined), [client]);
  return null;
}
