import { useMemo, useState } from "react";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { shiftMonth, type EventFormValues, type EventWrite } from "@/app/lib/calendar/view";
import { useCalendar, type UseCalendarOptions } from "./use-calendar";
import { CalendarForm, ShareDialog } from "./calendar-dialogs";
import { CalendarEventForm } from "./calendar-event-form";
import { calendarAccentOf, calendarErrorKey, type CalendarItem } from "./types";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

type DialogState =
  | { kind: "event"; id?: string }
  | { kind: "calendar"; id?: string }
  | { kind: "share"; id: string }
  | null;

export type CalendarPageProps = {
  options?: UseCalendarOptions;
};

export function CalendarPage({ options }: CalendarPageProps = {}) {
  const {
    status,
    error,
    userId,
    tz,
    month,
    today,
    days,
    calendars,
    chips,
    reminders,
    forms,
    writable,
    setMonth,
    reload,
    createEvent,
    updateEvent,
    deleteEvent,
    createCalendar,
    updateCalendar,
    deleteCalendar,
    shareCalendar,
    setMemberRole,
    removeMember,
    leaveCalendar,
  } = useCalendar(options);

  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<{ month: string; day: string } | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const selected = useMemo(() => {
    if (picked?.month === month) return picked.day;
    if (today.startsWith(month)) return today;
    return `${month}-01`;
  }, [month, picked, today]);

  const byId = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);

  const visibleChips = useMemo(
    () => chips.filter((c) => !hidden.has(c.calendar_id)),
    [chips, hidden],
  );

  const on = (day: string) => visibleChips.filter((c) => c.days.includes(day));
  const agenda = on(selected);
  const dayReminders = reminders.filter((r) => r.day === selected);

  const toggleCalendar = (id: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const monthLabel = useMemo(
    () =>
      new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(
        new Date(`${month}-01T00:00:00Z`),
      ),
    [month],
  );

  const prevMonth = shiftMonth(month, -1);
  const nextMonth = shiftMonth(month, 1);

  const newEventValues: EventFormValues = useMemo(() => {
    const targetCal = writable.find((c) => c.is_default && c.role === "owner") ?? writable[0];
    return {
      calendar_id: targetCal?.id ?? "",
      title: "",
      notes: "",
      location: "",
      all_day: false,
      start_date: selected,
      start_time: "09:00",
      end_date: selected,
      end_time: "10:00",
      timezone: tz,
      freq: "",
      interval: "1",
      byday: [],
      ends: "never",
      until: "",
      count: "",
    };
  }, [selected, tz, writable]);

  const timezones = useMemo(() => {
    try {
      return Intl.supportedValuesOf("timeZone");
    } catch {
      return ["UTC"];
    }
  }, []);

  const handleLeaveCalendar = async (cal: CalendarItem) => {
    const ok = window.confirm(
      t("bbff_feature.calendar.leave_confirm", { name: cal.name }),
    );
    if (!ok) return;
    setActionError(null);
    try {
      await leaveCalendar(cal.id);
    } catch (err) {
      setActionError(t(calendarErrorKey(err)));
    }
  };

  const handleSaveEvent = async (row: EventWrite, eventId?: string) => {
    setActionError(null);
    if (eventId) {
      await updateEvent(eventId, row);
    } else {
      await createEvent(row);
    }
  };

  const handleDeleteEvent = async (eventId: string) => {
    setActionError(null);
    await deleteEvent(eventId);
  };

  const handleSaveCalendar = async (input: { name: string; color: string }) => {
    setActionError(null);
    if (dialog?.kind === "calendar" && dialog.id) {
      await updateCalendar(dialog.id, input);
    } else {
      await createCalendar(input);
    }
  };

  const handleDeleteCalendar = async (calendarId: string) => {
    setActionError(null);
    await deleteCalendar(calendarId);
  };

  return (
    <div className="flex flex-col h-full w-full bg-background text-foreground" data-testid="calendar-page">
      {/* Header bar */}
      <div className="px-4 py-2.5 border-b border-border flex items-center gap-2 text-xs text-muted-foreground shrink-0">
        <CalendarDays className="h-4 w-4 text-foreground" />
        <span className="text-foreground font-medium">{t("bbff_feature.calendar.title")}</span>
        <nav className="ml-4 flex items-center gap-1" aria-label="Month">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setMonth(prevMonth)}
            aria-label={t("bbff_feature.calendar.prev_month")}
            data-testid="calendar-prev-month"
          >
            ‹
          </Button>
          <span className="text-foreground font-medium min-w-32 text-center select-none" data-testid="calendar-month-label">
            {monthLabel}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => setMonth(nextMonth)}
            aria-label={t("bbff_feature.calendar.next_month")}
            data-testid="calendar-next-month"
          >
            ›
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              setMonth(today.slice(0, 7));
              setPicked({ month: today.slice(0, 7), day: today });
            }}
            className="ml-1"
            data-testid="calendar-today-btn"
          >
            {t("bbff_feature.calendar.today")}
          </Button>
        </nav>
        <span className="ml-auto text-xs text-muted-foreground select-none" data-testid="calendar-tz-display">
          {tz}
        </span>
      </div>

      {/* Main body: sidebar rail + month grid & agenda */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left rail: calendars */}
        <aside className="w-60 shrink-0 border-r border-border overflow-y-auto p-3 space-y-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDialog({ kind: "calendar" })}
            className="w-full text-xs"
            data-testid="calendar-new-cal-btn"
          >
            {t("bbff_feature.calendar.new_calendar")}
          </Button>

          <ul className="space-y-1" data-testid="calendar-list">
            {calendars.map((c) => (
              <li
                key={c.id}
                className="rounded-lg px-2 py-1.5 hover:bg-muted/50 transition"
                data-testid="calendar-row"
                data-calendar-id={c.id}
              >
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={!hidden.has(c.id)}
                    onChange={() => toggleCalendar(c.id)}
                    className="w-3.5 h-3.5 rounded border-input"
                    aria-label={`Show ${c.name}`}
                  />
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${calendarAccentOf(c.color).dot}`}
                    aria-hidden="true"
                  />
                  <span className="truncate text-sm font-medium text-foreground">{c.name}</span>
                </label>
                {c.role !== "owner" && (
                  <p className="pl-6 text-[11px] text-muted-foreground truncate">
                    {c.owner_email
                      ? t("bbff_feature.calendar.shared_by", { email: c.owner_email })
                      : t("bbff_feature.calendar.shared_by_user")}{" "}
                    · {c.role === "editor" ? t("bbff_feature.calendar.can_edit") : t("bbff_feature.calendar.view_only")}
                  </p>
                )}
                <div className="pl-6 flex gap-3 text-[11px] text-muted-foreground pt-0.5">
                  {c.role === "owner" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setDialog({ kind: "share", id: c.id })}
                        className="hover:text-foreground underline-offset-2 hover:underline"
                        data-testid={`calendar-share-btn-${c.id}`}
                      >
                        {t("bbff_feature.calendar.share")}
                        {c.members.length ? ` (${c.members.length})` : ""}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDialog({ kind: "calendar", id: c.id })}
                        className="hover:text-foreground underline-offset-2 hover:underline"
                        data-testid={`calendar-edit-btn-${c.id}`}
                      >
                        {t("bbff_feature.calendar.edit_calendar")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleLeaveCalendar(c)}
                      className="hover:text-destructive underline-offset-2 hover:underline"
                      data-testid={`calendar-leave-btn-${c.id}`}
                    >
                      {t("bbff_feature.calendar.leave")}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </aside>

        {/* Main area */}
        <main className="flex-1 overflow-y-auto flex flex-col">
          {/* Status or Error banners */}
          {error != null && (
            <div
              className="m-3 mb-0 p-2.5 rounded-lg text-sm border bg-destructive/10 border-destructive/30 text-destructive flex items-center justify-between"
              role="alert"
              data-testid="calendar-error"
            >
              <span>{t(calendarErrorKey(error))}</span>
              <Button type="button" variant="outline" size="xs" onClick={reload} className="ml-3 shrink-0">
                {t("bbff_feature.calendar.retry")}
              </Button>
            </div>
          )}
          {actionError && (
            <div
              className="m-3 mb-0 p-2.5 rounded-lg text-sm border bg-destructive/10 border-destructive/30 text-destructive"
              role="alert"
              data-testid="calendar-action-error"
            >
              {actionError}
            </div>
          )}

          {status === "loading" && calendars.length === 0 && (
            <div className="p-8 text-center text-sm text-muted-foreground" data-testid="calendar-loading">
              {t("bbff_feature.calendar.loading")}
            </div>
          )}

          {/* Month Grid */}
          <div className="p-3">
            <div className="grid grid-cols-7 text-[11px] text-muted-foreground pb-1 font-medium">
              {WEEKDAYS.map((d) => (
                <div key={d} className="px-1">
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 border-l border-t border-border" data-testid="calendar-grid">
              {days.map((d) => {
                const list = on(d);
                const inMonth = d.startsWith(month);
                const isSelected = d === selected;
                const isToday = d === today;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setPicked({ month, day: d })}
                    aria-pressed={isSelected}
                    aria-label={`${dayLabel(d)}, ${list.length} event${list.length === 1 ? "" : "s"}`}
                    data-testid="calendar-day-cell"
                    data-day={d}
                    className={`min-h-24 p-1 text-left border-r border-b border-border flex flex-col gap-0.5 min-w-0 transition ${
                      isSelected ? "bg-muted/70" : "hover:bg-muted/30"
                    } ${inMonth ? "" : "opacity-40"}`}
                  >
                    <span className="flex items-center justify-between text-xs">
                      <span
                        className={
                          isToday
                            ? "bg-primary text-primary-foreground rounded-full px-1.5 font-medium"
                            : "text-foreground px-1"
                        }
                      >
                        {Number(d.slice(8))}
                      </span>
                      {reminders.some((r) => r.day === d) && (
                        <span title={t("bbff_feature.calendar.reminder")} aria-hidden="true">
                          ⏰
                        </span>
                      )}
                    </span>
                    {list.slice(0, 3).map((c) => (
                      <span
                        key={c.key}
                        className={`truncate rounded px-1 text-[11px] border ${calendarAccentOf(byId.get(c.calendar_id)?.color ?? "").chip}`}
                        data-testid="calendar-chip"
                        data-event-id={c.event_id}
                      >
                        {c.title}
                      </span>
                    ))}
                    {list.length > 3 && (
                      <span className="px-1 text-[11px] text-muted-foreground">
                        +{list.length - 3} more
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected day agenda */}
          <section className="px-4 pb-6" aria-label="Selected day" data-testid="calendar-agenda">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-semibold text-foreground">{dayLabel(selected)}</h2>
              {writable.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setDialog({ kind: "event" })}
                  data-testid="calendar-new-event-btn"
                >
                  {t("bbff_feature.calendar.new_event")}
                </Button>
              )}
            </div>

            {agenda.length === 0 && dayReminders.length === 0 ? (
              <p className="text-sm text-muted-foreground py-2" data-testid="calendar-agenda-empty">
                {t("bbff_feature.calendar.nothing_on_day")}
              </p>
            ) : (
              <ul className="space-y-1.5" data-testid="calendar-agenda-list">
                {dayReminders.map((r) => (
                  <li
                    key={r.id}
                    className="flex items-center gap-3 rounded-xl border border-border bg-card p-2.5 text-sm text-card-foreground"
                    data-testid="calendar-agenda-reminder"
                  >
                    <span aria-hidden="true">⏰</span>
                    <span className="text-xs text-muted-foreground w-36 shrink-0">{r.time}</span>
                    <span className="truncate font-medium">{r.text}</span>
                    <span className="ml-auto text-[11px] text-muted-foreground font-medium">
                      {t("bbff_feature.calendar.reminder")}
                    </span>
                  </li>
                ))}
                {agenda.map((c) => (
                  <li
                    key={c.key}
                    className="flex items-center gap-3 rounded-xl border border-border bg-card p-2.5 text-sm text-card-foreground"
                    data-testid="calendar-agenda-item"
                    data-event-id={c.event_id}
                  >
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${calendarAccentOf(byId.get(c.calendar_id)?.color ?? "").dot}`}
                      aria-hidden="true"
                    />
                    <span className="text-xs text-muted-foreground w-36 shrink-0">{c.time}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {c.title}
                        {c.recurring && (
                          <span
                            className="ml-1.5 text-muted-foreground"
                            title={t("bbff_feature.calendar.repeats")}
                          >
                            ↻
                          </span>
                        )}
                      </span>
                      {c.location && (
                        <span className="block truncate text-xs text-muted-foreground">
                          {c.location}
                        </span>
                      )}
                    </span>
                    {forms[c.event_id]?.editable && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setDialog({ kind: "event", id: c.event_id })}
                        className="text-xs text-muted-foreground hover:text-foreground px-2"
                        data-testid={`calendar-edit-event-btn-${c.event_id}`}
                      >
                        {t("bbff_feature.calendar.edit_event")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </main>
      </div>

      {/* Modals */}
      {dialog?.kind === "event" && (
        <CalendarEventForm
          id={dialog.id}
          values={dialog.id ? forms[dialog.id] ?? newEventValues : newEventValues}
          calendars={writable}
          timezones={timezones}
          onSave={handleSaveEvent}
          onDelete={handleDeleteEvent}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "calendar" && (
        <CalendarForm
          calendar={dialog.id ? byId.get(dialog.id) : undefined}
          onSave={handleSaveCalendar}
          onDelete={handleDeleteCalendar}
          onClose={() => setDialog(null)}
        />
      )}

      {dialog?.kind === "share" && byId.has(dialog.id) && (
        <ShareDialog
          calendar={byId.get(dialog.id)!}
          onShare={shareCalendar}
          onSetMemberRole={setMemberRole}
          onRemoveMember={removeMember}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

export default CalendarPage;
