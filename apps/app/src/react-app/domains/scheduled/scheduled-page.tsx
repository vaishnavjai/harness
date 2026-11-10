/** @jsxImportSource react */
import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";

import type { HarnessServerClient, ScheduledRun, ScheduledTaskView } from "@/app/lib/harness-server";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { SegmentedToggle } from "@/react-app/design-system/bbff";
import { ConfirmModal } from "@/react-app/design-system/modals/confirm-modal";
import { BbffRemindersPage } from "../reminders/bbff-reminders-page";
import { workspaceSessionRoute } from "../../shell/workspace-routes";
import { useScheduledClient } from "./use-scheduled-client";

const REFRESH_MS = 15_000;
const QUERY_KEY = ["scheduled-tasks"];

const formatTime = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function statusKey(task: ScheduledTaskView) {
  if (task.state !== "idle") return `bbff_feature.scheduled.status_${task.state}`;
  if (task.done) return "bbff_feature.scheduled.status_done";
  return task.paused ? "bbff_feature.scheduled.status_paused" : "bbff_feature.scheduled.status_active";
}

function TaskRow({ task, onAction, onOpen }: {
  task: ScheduledTaskView;
  onAction: (action: "run" | "pause" | "delete", task: ScheduledTaskView) => void;
  onOpen: (run: ScheduledRun) => void;
}) {
  const run = task.lastRun;
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border/50 px-3 py-3" data-testid="scheduled-task-row">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 break-words text-sm font-medium">{task.name}</p>
        <span className="shrink-0 rounded-full border border-border/50 px-2 py-0.5 text-xs text-muted-foreground" data-testid="scheduled-task-status">
          {t(statusKey(task))}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">{task.summary}</p>
      {task.nextRuns.length ? (
        <ul className="text-xs text-muted-foreground">
          {task.nextRuns.map((ms, index) => (
            <li data-next-run="" key={ms}>{index === 0 ? `${t("bbff_feature.scheduled.next")} ` : ""}{formatTime(ms)}</li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">{t("bbff_feature.scheduled.no_next")}</p>
      )}
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        {run ? (
          <>
            <span>{t("bbff_feature.scheduled.last_run")} {formatTime(run.finishedAt ?? run.startedAt ?? 0)} · {t(`bbff_feature.scheduled.run_${run.status}`)}</span>
            {run.sessionId ? (
              <Button type="button" variant="outline" size="xs" data-testid="scheduled-open-run" onClick={() => onOpen(run)}>
                {t("bbff_feature.scheduled.open_run")}
              </Button>
            ) : null}
          </>
        ) : (
          <span>{t("bbff_feature.scheduled.no_runs")}</span>
        )}
      </p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="xs" data-testid="scheduled-run-now" disabled={task.state !== "idle"} onClick={() => onAction("run", task)}>
          {t("bbff_feature.scheduled.run_now")}
        </Button>
        <Button type="button" variant="outline" size="xs" data-testid="scheduled-pause" disabled={task.done && !task.paused} onClick={() => onAction("pause", task)}>
          {t(task.paused ? "bbff_feature.scheduled.resume" : "bbff_feature.scheduled.pause")}
        </Button>
        <Button type="button" variant="destructive" size="xs" data-testid="scheduled-delete" disabled={task.state === "running"} onClick={() => onAction("delete", task)}>
          {t("bbff_feature.scheduled.delete")}
        </Button>
      </div>
    </li>
  );
}

function TasksTab({ client }: { client: HarnessServerClient | null }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState<ScheduledTaskView | null>(null);
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => client!.listScheduledTasks(),
    enabled: client !== null,
    refetchInterval: REFRESH_MS,
  });

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      toast.error(t("bbff_feature.scheduled.action_failed", { reason: error instanceof Error ? error.message : String(error) }));
    }
    await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  };
  const onAction = (action: "run" | "pause" | "delete", task: ScheduledTaskView) => {
    if (!client) return;
    if (action === "delete") setDeleting(task);
    else if (action === "run") void act(() => client.runScheduledTask(task.id));
    else void act(() => client.setScheduledTaskPaused(task.id, !task.paused));
  };

  if (query.isError && !query.data) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive" data-testid="scheduled-error">
        <span>{t("bbff_feature.scheduled.error")}</span>
        <Button type="button" variant="outline" size="xs" onClick={() => void query.refetch()}>{t("bbff_feature.scheduled.retry")}</Button>
      </div>
    );
  }
  if (!query.data) {
    return <p className="py-10 text-center text-sm text-muted-foreground" data-testid="scheduled-loading">{t("bbff_feature.scheduled.loading")}</p>;
  }
  return (
    <>
      <p className="text-xs text-muted-foreground">{t("bbff_feature.scheduled.note")}</p>
      {query.data.tasks.length === 0 ? (
        <div className="flex min-h-[200px] flex-col items-center justify-center gap-3 p-8 text-center" data-testid="scheduled-empty">
          <CalendarClock className="h-8 w-8 text-muted-foreground/60" aria-hidden="true" />
          <p className="max-w-sm text-sm text-muted-foreground">{t("bbff_feature.scheduled.empty")}</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {query.data.tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              onAction={onAction}
              onOpen={(run) => navigate(workspaceSessionRoute(run.workspaceId, run.sessionId))}
            />
          ))}
        </ul>
      )}
      <ConfirmModal
        open={deleting !== null}
        title={t("bbff_feature.scheduled.delete_title")}
        message={t("bbff_feature.scheduled.delete_message", { name: deleting?.name ?? "" })}
        confirmLabel={t("bbff_feature.scheduled.delete")}
        cancelLabel={t("bbff_feature.scheduled.cancel")}
        variant="danger"
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target && client) void act(() => client.deleteScheduledTask(target.id));
        }}
      />
    </>
  );
}

export type ScheduledPageProps = {
  /** Test seam; the app resolves its own local server client. */
  client?: HarnessServerClient | null;
};

export function ScheduledPage({ client: override }: ScheduledPageProps) {
  const client = useScheduledClient(override);
  const navigate = useNavigate();
  const tab = useLocation().pathname.startsWith("/scheduled/reminders") ? "reminders" : "tasks";
  return (
    <div className="flex h-full w-full flex-col bg-background text-foreground" data-testid="scheduled-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/50 px-4">
        <CalendarClock className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-base font-semibold">{t("bbff_feature.scheduled.title")}</h1>
      </header>
      <div className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-6">
          <SegmentedToggle
            ariaLabel={t("bbff_feature.scheduled.tabs")}
            value={tab}
            onChange={(next) => navigate(next === "tasks" ? "/scheduled" : "/scheduled/reminders")}
            options={[
              { value: "tasks", label: t("bbff_feature.scheduled.tab_tasks") },
              { value: "reminders", label: t("bbff_feature.scheduled.tab_reminders") },
            ]}
          />
          {tab === "tasks" ? <TasksTab client={client} /> : <BbffRemindersPage embedded />}
        </div>
      </div>
    </div>
  );
}

export default ScheduledPage;
