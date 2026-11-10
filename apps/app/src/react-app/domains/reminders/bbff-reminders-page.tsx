/** @jsxImportSource react */
import { Bell, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { reminderErrorKey, type BbffReminder } from "@/app/lib/reminders";
import { useBbffReminders, type UseBbffRemindersOptions } from "./use-bbff-reminders";

/** Local date and time of a reminder, e.g. "Nov 1, 2026, 3:30 PM". */
export function formatReminderTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function recurrenceLabel(reminder: BbffReminder): string | null {
  if (reminder.recurrence === "daily") return t("bbff_feature.reminders.recurrence_daily");
  if (reminder.recurrence === "weekly") return t("bbff_feature.reminders.recurrence_weekly");
  return null;
}

export type BbffRemindersPageProps = {
  options?: UseBbffRemindersOptions;
  /** Rendered inside another page (the Scheduled tab): no header and no scroll wrapper of its own. */
  embedded?: boolean;
};

export function BbffRemindersPage({ options, embedded = false }: BbffRemindersPageProps) {
  const reminders = useBbffReminders(options);
  const upcoming = reminders.reminders.filter((r) => r.active);
  const recent = reminders.reminders.filter((r) => !r.active);

  let body: React.ReactNode;
  if (reminders.status === "loading") {
    body = (
      <p className="py-10 text-center text-sm text-muted-foreground" data-testid="bbff-reminders-loading">
        {t("bbff_feature.reminders.loading")}
      </p>
    );
  } else if (reminders.status === "error") {
    body = (
      <div
        className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        data-testid="bbff-reminders-error"
      >
        <span>{t(reminderErrorKey(reminders.error))}</span>
        <Button type="button" variant="outline" size="xs" onClick={reminders.reload} className="ml-3 shrink-0">
          {t("bbff_feature.reminders.retry")}
        </Button>
      </div>
    );
  } else if (reminders.reminders.length === 0) {
    body = (
      <div className="flex min-h-[240px] flex-col items-center justify-center p-8 text-center" data-testid="bbff-reminders-empty">
        <div className="mb-4 rounded-full bg-muted/50 p-4">
          <Bell className="h-8 w-8 text-muted-foreground/60" />
        </div>
        <p className="max-w-sm text-sm text-muted-foreground">{t("bbff_feature.reminders.empty")}</p>
      </div>
    );
  } else {
    body = (
      <>
        <section className="flex flex-col gap-2" data-testid="bbff-reminders-upcoming">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("bbff_feature.reminders.upcoming")} ({upcoming.length})
          </h2>
          {upcoming.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("bbff_feature.reminders.empty_upcoming")}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {upcoming.map((reminder) => (
                <li
                  key={reminder.id}
                  className="flex items-center gap-3 rounded-xl border border-border/50 px-3 py-2"
                  data-testid="bbff-reminder-upcoming-row"
                >
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm">{reminder.message ?? t("bbff_feature.reminders.fallback_message")}</p>
                    <p className="text-xs text-muted-foreground">
                      <span>{reminder.reminderType}</span>
                      {" · "}
                      <span>{formatReminderTime(reminder.fireAt)}</span>
                      {recurrenceLabel(reminder) && <span>{" · "}{recurrenceLabel(reminder)}</span>}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={reminders.pending.has(reminder.id)}
                    onClick={() => void reminders.markDone(reminder.id)}
                    className="shrink-0 gap-1"
                    data-testid="bbff-reminder-mark-done"
                  >
                    <Check className="h-3 w-3" />
                    {t("bbff_feature.reminders.mark_done")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="flex flex-col gap-2" data-testid="bbff-reminders-recent">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("bbff_feature.reminders.recent")}
          </h2>
          {recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("bbff_feature.reminders.empty_recent")}</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {recent.map((reminder) => (
                <li
                  key={reminder.id}
                  className="flex items-center gap-3 rounded-xl px-3 py-2 opacity-70"
                  data-testid="bbff-reminder-recent-row"
                >
                  <Check className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm">{reminder.message ?? t("bbff_feature.reminders.fallback_message")}</p>
                    <p className="text-xs text-muted-foreground">
                      <span>{reminder.reminderType}</span>
                      {" · "}
                      <span>{formatReminderTime(reminder.lastFiredAt ?? reminder.fireAt)}</span>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </>
    );
  }

  const actionError = reminders.actionErrorKey && (
    <p className="text-sm text-destructive" role="alert" data-testid="bbff-reminders-action-error">
      {t("bbff_feature.reminders.mark_done_failed", { reason: t(reminders.actionErrorKey) })}
    </p>
  );

  if (embedded) {
    return (
      <div className="flex flex-col gap-6" data-testid="bbff-reminders-page">
        {actionError}
        {body}
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col bg-background text-foreground" data-testid="bbff-reminders-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border/50 px-4">
        <Bell className="h-5 w-5 text-muted-foreground" />
        <h1 className="text-base font-semibold">{t("bbff_feature.reminders.title")}</h1>
      </header>
      <div className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-6">
          {actionError}
          {body}
        </div>
      </div>
    </div>
  );
}

export default BbffRemindersPage;
