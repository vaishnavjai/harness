/** @jsxImportSource react */
import { useContext, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useUiStateStore } from "../../shell/ui-state-store";
import { BbffVoiceLiveContext, BbffVoiceTasksContext } from "./harness-voice-dock";
import type { VoiceTask, VoiceTaskStatus } from "./harness-voice-tasks";
import { LiveAvatar, voiceModeLabel } from "./live-avatar";

const CARDS_SHOWN = 6;
const STATUS_KEY: Record<VoiceTaskStatus, string> = {
  waiting: "bbff_voice.task_waiting",
  starting: "bbff_voice.task_starting",
  running: "bbff_voice.task_running",
  needs_user: "bbff_voice.task_needs_user",
  done: "bbff_voice.task_done",
  failed: "bbff_voice.task_failed",
};
const OPENABLE: ReadonlySet<VoiceTaskStatus> = new Set(["needs_user", "done", "failed"]);
// Escape in these is left to the control (closing a menu, clearing a field) or to the side panel.
const KEEPS_ESCAPE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-voice-side-panel]';

/**
 * The Harness session pane while voice runs: avatar, live transcript and one card per voice task.
 * Mounted over the session pane only, so the side panel beside it stays visible and follows the tasks.
 */
export function HarnessLiveScreen({ onOpenSession }: { onOpenSession: (workspaceId: string, sessionId: string) => void }) {
  const live = useContext(BbffVoiceLiveContext);
  const tasks = useContext(BbffVoiceTasksContext);
  const showing = live?.view === "live";
  const exit = live?.exit;

  // Escape ends voice, unless it is meant for a field or the side panel.
  useEffect(() => {
    if (!showing || !exit) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.target instanceof Element && event.target.closest(KEEPS_ESCAPE)) return;
      event.preventDefault();
      exit();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showing, exit]);

  // When a voice task's session opens a side panel (the agent used the browser or another tool), show that session.
  const panels = useUiStateStore((state) => state.sidePanelState);
  const seen = useRef(panels);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const openRef = useRef(onOpenSession);
  openRef.current = onOpenSession;
  useEffect(() => {
    const before = seen.current;
    seen.current = panels;
    if (!showing) return;
    for (const task of tasksRef.current) {
      if (task.sessionId && !before[task.sessionId] && panels[task.sessionId]) openRef.current(task.workspaceId, task.sessionId);
    }
  }, [panels, showing]);

  if (!live || !showing) return null;
  const cards = tasks.slice(-CARDS_SHOWN);
  const select = (task: VoiceTask) => {
    if (task.sessionId) onOpenSession(task.workspaceId, task.sessionId);
  };
  const open = (task: VoiceTask) => {
    select(task);
    live.setView("bar");
  };

  return (
    <div
      role="region"
      aria-label={t("bbff_voice.live_screen_label")}
      className="absolute inset-0 z-20 flex flex-col bg-background text-foreground"
      data-testid="bbff-live-screen"
    >
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border/50 px-4">
        <span className="flex items-center gap-2 text-sm">
          <span className={cn("inline-block size-2 rounded-full", live.mode === "idle" ? "bg-muted-foreground/40" : "bg-primary animate-pulse")} aria-hidden="true" />
          <span className="font-medium">{t("bbff_voice.live_label")}</span>
          <span className="text-muted-foreground" data-testid="bbff-voice-mode">{voiceModeLabel(live.mode, live.userSpeaking)}</span>
        </span>
        <span className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => live.setView("bar")} data-testid="bbff-live-show-session">
            {t("bbff_voice.show_session")}
          </Button>
          <Button type="button" size="lg" onClick={live.exit} className="gap-1.5" data-testid="bbff-voice-exit">
            <X className="h-4 w-4" />
            <span>{t("bbff_voice.end_live")}</span>
          </Button>
        </span>
      </header>

      <section className="flex min-h-0 flex-1 flex-col items-center gap-5 overflow-y-auto p-6">
        <LiveAvatar mode={live.mode} userSpeaking={live.userSpeaking} analyser={live.analyser} />

        <p className="min-h-10 max-w-xl text-center text-lg leading-snug text-foreground/90" aria-live="polite" data-testid="bbff-voice-interim">
          {live.interimText || (live.mode === "listening" ? t("bbff_voice.prompt") : " ")}
        </p>

        {live.notice && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
            data-testid="bbff-voice-notice"
          >
            <span>{live.notice}</span>
            {live.retry && (
              <Button type="button" variant="outline" size="xs" onClick={live.retry} className="shrink-0">
                {t("bbff_voice.retry")}
              </Button>
            )}
          </div>
        )}

        <ul aria-label={t("bbff_voice.tasks_label")} className="flex w-full max-w-xl flex-col gap-2" data-testid="bbff-live-tasks">
          {cards.length === 0 && <li className="text-center text-sm text-muted-foreground">{t("bbff_voice.task_empty")}</li>}
          {cards.map((task) => (
            <li
              key={task.number}
              className="flex items-center gap-3 rounded-xl border border-border/50 bg-muted/40 px-3 py-2 text-sm"
              data-testid={`bbff-live-task-${task.number}`}
              data-status={task.status}
            >
              <button type="button" onClick={() => select(task)} disabled={!task.sessionId} className="flex min-w-0 flex-1 items-center gap-3 text-left" data-testid={`bbff-live-task-${task.number}-select`}>
                <span className="shrink-0 font-medium">{t("bbff_voice.task_number", { n: task.number })}</span>
                <span className="min-w-0 flex-1 truncate text-foreground/80">{task.title}</span>
                <span className={cn("shrink-0 text-xs", task.status === "needs_user" ? "text-primary" : task.status === "failed" ? "text-destructive" : "text-muted-foreground")}>
                  {t(STATUS_KEY[task.status])}
                </span>
              </button>
              {OPENABLE.has(task.status) && task.sessionId && (
                <Button type="button" variant="outline" size="xs" onClick={() => open(task)} aria-label={t("bbff_voice.task_open_label", { n: task.number })} data-testid={`bbff-live-task-${task.number}-open`}>
                  {t("bbff_voice.task_open")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
