import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { parseEventForm, type EventFormValues, type EventWrite } from "@/app/lib/calendar/view";
import { Field, inputClass, Modal } from "./calendar-dialogs";
import { calendarErrorKey } from "./types";

const DAYS = [
  ["MO", "Mon"],
  ["TU", "Tue"],
  ["WE", "Wed"],
  ["TH", "Thu"],
  ["FR", "Fri"],
  ["SA", "Sat"],
  ["SU", "Sun"],
] as const;

const UNIT: Record<string, string> = {
  DAILY: "day(s)",
  WEEKLY: "week(s)",
  MONTHLY: "month(s)",
};

export type CalendarEventFormProps = {
  id?: string;
  values: EventFormValues;
  calendars: { id: string; name: string }[];
  timezones: string[];
  onSave: (row: EventWrite, id?: string) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onClose: () => void;
};

export function CalendarEventForm({
  id,
  values: v,
  calendars,
  timezones,
  onSave,
  onDelete,
  onClose,
}: CalendarEventFormProps) {
  const [allDay, setAllDay] = useState(v.all_day);
  const [freq, setFreq] = useState(v.freq);
  const [ends, setEnds] = useState(v.ends);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    const parsed = parseEventForm(fd);
    if ("error" in parsed) {
      setError(parsed.error);
      return;
    }

    setSaving(true);
    try {
      await onSave(parsed.row, id);
      onClose();
    } catch (err) {
      setError(t(calendarErrorKey(err)));
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!id || !onDelete) return;
    const ok = window.confirm(
      v.freq
        ? t("bbff_feature.calendar.delete_series_confirm")
        : t("bbff_feature.calendar.delete_event_confirm"),
    );
    if (!ok) return;

    setSaving(true);
    setError(null);
    try {
      await onDelete(id);
      onClose();
    } catch (err) {
      setError(t(calendarErrorKey(err)));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={id ? t("bbff_feature.calendar.edit_event") : t("bbff_feature.calendar.new_event")}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-3">
        {error && (
          <p
            className="p-2.5 rounded-lg text-sm bg-destructive/10 border border-destructive/30 text-destructive"
            role="alert"
          >
            {error}
          </p>
        )}
        <Field label="Title">
          <input
            name="title"
            required
            maxLength={200}
            defaultValue={v.title}
            autoFocus
            className={inputClass}
          />
        </Field>
        <Field label="Calendar">
          <select name="calendar_id" defaultValue={v.calendar_id} className={inputClass}>
            {calendars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
          <input
            type="checkbox"
            name="all_day"
            checked={allDay}
            onChange={(e) => setAllDay(e.target.checked)}
            className="w-4 h-4 rounded border-input"
          />
          All day
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Starts">
            <input
              type="date"
              name="start_date"
              required
              defaultValue={v.start_date}
              className={inputClass}
            />
          </Field>
          <Field label={allDay ? "Ends (last day)" : "Ends"}>
            <input
              type="date"
              name="end_date"
              required
              defaultValue={v.end_date}
              className={inputClass}
            />
          </Field>
          {!allDay && (
            <>
              <input
                type="time"
                name="start_time"
                required
                defaultValue={v.start_time}
                aria-label="Start time"
                className={inputClass}
              />
              <input
                type="time"
                name="end_time"
                required
                defaultValue={v.end_time}
                aria-label="End time"
                className={inputClass}
              />
            </>
          )}
        </div>
        {allDay ? (
          <input type="hidden" name="timezone" value={v.timezone} />
        ) : (
          <Field label="Timezone">
            <input
              name="timezone"
              required
              list="calendar-timezones"
              defaultValue={v.timezone}
              className={inputClass}
            />
            <datalist id="calendar-timezones">
              {timezones.map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
          </Field>
        )}

        <Field label="Repeat">
          <select
            name="freq"
            value={freq}
            onChange={(e) => setFreq(e.target.value as EventFormValues["freq"])}
            className={inputClass}
          >
            <option value="">Does not repeat</option>
            <option value="DAILY">Daily</option>
            <option value="WEEKLY">Weekly</option>
            <option value="MONTHLY">Monthly</option>
          </select>
        </Field>
        {freq && (
          <div className="space-y-3 rounded-lg border border-border p-3">
            <label className="flex items-center gap-2 text-sm text-foreground">
              Every
              <input
                type="number"
                name="interval"
                min={1}
                max={999}
                defaultValue={v.interval}
                className={`${inputClass} w-20`}
              />
              {UNIT[freq]}
            </label>
            {freq === "WEEKLY" && (
              <fieldset className="flex flex-wrap gap-1.5">
                <legend className="sr-only">On days</legend>
                {DAYS.map(([code, name]) => (
                  <label key={code} className="cursor-pointer">
                    <input
                      type="checkbox"
                      name="byday"
                      value={code}
                      defaultChecked={v.byday.includes(code)}
                      className="sr-only peer"
                    />
                    <span className="block px-2 py-1 rounded-md text-xs border border-border peer-checked:bg-primary/20 peer-checked:border-primary peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
                      {name}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            <fieldset className="space-y-1.5 text-sm">
              <legend className="text-xs text-muted-foreground mb-1 font-medium">Ends</legend>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="ends"
                  value="never"
                  checked={ends === "never"}
                  onChange={() => setEnds("never")}
                  className="rounded-full"
                />
                Never
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="ends"
                  value="until"
                  checked={ends === "until"}
                  onChange={() => setEnds("until")}
                  className="rounded-full"
                />
                On
                <input
                  type="date"
                  name="until"
                  required={ends === "until"}
                  disabled={ends !== "until"}
                  defaultValue={v.until}
                  aria-label="Last date"
                  className={`${inputClass} w-auto`}
                />
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="ends"
                  value="count"
                  checked={ends === "count"}
                  onChange={() => setEnds("count")}
                  className="rounded-full"
                />
                After
                <input
                  type="number"
                  name="count"
                  min={1}
                  max={9999}
                  required={ends === "count"}
                  disabled={ends !== "count"}
                  defaultValue={v.count}
                  aria-label="Number of times"
                  className={`${inputClass} w-20`}
                />
                times
              </label>
            </fieldset>
          </div>
        )}

        <Field label="Location">
          <input name="location" maxLength={200} defaultValue={v.location} className={inputClass} />
        </Field>
        <Field label="Notes">
          <textarea
            name="notes"
            rows={3}
            maxLength={4000}
            defaultValue={v.notes}
            className={`${inputClass} resize-none`}
          />
        </Field>
        {id && freq && (
          <p className="text-xs text-muted-foreground">Changes apply to every occurrence.</p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={saving}>
            {t("bbff_feature.calendar.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {t("bbff_feature.calendar.save")}
          </Button>
        </div>
      </form>

      {id && onDelete && (
        <div className="mt-3 border-t border-border pt-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDelete}
            disabled={saving}
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            {v.freq
              ? t("bbff_feature.calendar.delete_series")
              : t("bbff_feature.calendar.delete_event")}
          </Button>
        </div>
      )}
    </Modal>
  );
}
