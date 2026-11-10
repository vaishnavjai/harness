/** @jsxImportSource react */
import { useEffect } from "react";

import type { HarnessServerClient, ScheduledRun } from "../../../app/lib/harness-server";
import type { NotificationInput } from "../../kernel/notification-store";
import { isDesktopRuntime } from "../../../app/utils";
import { notifyEvent } from "../../shell/notifications";
import { useScheduledClient } from "./use-scheduled-client";

const CURSOR_KEY = "harness.scheduled.notified-until";
const POLL_MS = 30_000;

type RunsClient = Pick<HarnessServerClient, "listScheduledTasks">;

function readCursor(): number | null {
  try {
    const value = Number(window.localStorage.getItem(CURSOR_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeCursor(at: number): void {
  try {
    window.localStorage.setItem(CURSOR_KEY, String(Math.floor(at)));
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

/** One poll: notify each run that finished since the last one. The first poll only sets the cursor. */
export async function pollScheduledRuns(client: RunsClient): Promise<void> {
  let runs: ScheduledRun[];
  try {
    runs = (await client.listScheduledTasks()).runs;
  } catch {
    return;
  }
  const finished = runs.filter((run) => run.finishedAt !== null);
  const newest = Math.max(0, ...finished.map((run) => run.finishedAt as number));
  const cursor = readCursor();
  if (cursor === null) {
    writeCursor(newest || Date.now());
    return;
  }
  const fresh = finished.filter((run) => (run.finishedAt as number) > cursor).sort((a, b) => (a.finishedAt as number) - (b.finishedAt as number));
  for (const run of fresh) notifyEvent(scheduledRunNotification(run));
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

/** Mounted once at the app level. Renders nothing; puts finished scheduled runs in the bell. */
export function ScheduledRunListener() {
  const client = useScheduledClient();
  // Only the desktop app runs scheduled tasks.
  useEffect(() => (client && isDesktopRuntime() ? startScheduledRunListener(client) : undefined), [client]);
  return null;
}
