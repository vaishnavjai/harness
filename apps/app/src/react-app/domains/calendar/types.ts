import type { EventFormValues } from "@/app/lib/calendar/view";
import type { CalendarPerson, Role } from "@/app/lib/calendar/store";
import { BbffDataError } from "@/app/lib/bbff-data";

export type CalendarItem = {
  id: string;
  name: string;
  color: string;
  kind: "native" | "ics";
  is_default: boolean;
  role: Role;
  owner_email: string | null;
  members: { user_id: string; email: string; role: Role }[];
  feed_url: string | null;
  import_error: string | null;
};

export type Chip = {
  key: string;
  event_id: string;
  calendar_id: string;
  title: string;
  location: string | null;
  all_day: boolean;
  recurring: boolean;
  sort: number;
  time: string;
  days: string[];
};

export type ReminderChip = {
  id: string;
  text: string;
  time: string;
  day: string;
};

export type EventForms = Record<string, EventFormValues & { editable: boolean }>;

export const CALENDAR_ACCENT_KEYS = ["emerald", "sky", "violet", "amber", "rose"] as const;
export type CalendarAccentKey = (typeof CALENDAR_ACCENT_KEYS)[number];

export type CalendarAccentClasses = {
  dot: string;
  swatch: string;
  chip: string;
  active: string;
};

export const CALENDAR_ACCENTS: Record<CalendarAccentKey, CalendarAccentClasses> = {
  emerald: {
    dot: "bg-emerald-500",
    swatch: "bg-emerald-500",
    chip: "bg-emerald-500/15 border-emerald-500/30 text-emerald-950 dark:text-emerald-100",
    active: "bg-emerald-500/15 border-emerald-500/30",
  },
  sky: {
    dot: "bg-sky-500",
    swatch: "bg-sky-500",
    chip: "bg-sky-500/15 border-sky-500/30 text-sky-950 dark:text-sky-100",
    active: "bg-sky-500/15 border-sky-500/30",
  },
  violet: {
    dot: "bg-violet-500",
    swatch: "bg-violet-500",
    chip: "bg-violet-500/15 border-violet-500/30 text-violet-950 dark:text-violet-100",
    active: "bg-violet-500/15 border-violet-500/30",
  },
  amber: {
    dot: "bg-amber-500",
    swatch: "bg-amber-500",
    chip: "bg-amber-500/15 border-amber-500/30 text-amber-950 dark:text-amber-100",
    active: "bg-amber-500/15 border-amber-500/30",
  },
  rose: {
    dot: "bg-rose-500",
    swatch: "bg-rose-500",
    chip: "bg-rose-500/15 border-rose-500/30 text-rose-950 dark:text-rose-100",
    active: "bg-rose-500/15 border-rose-500/30",
  },
};

export function calendarAccentOf(key: string): CalendarAccentClasses {
  return CALENDAR_ACCENTS[key as CalendarAccentKey] ?? CALENDAR_ACCENTS.emerald;
}

export function calendarErrorKey(error: unknown): string {
  if (error instanceof BbffDataError) {
    return `bbff_feature.calendar.error_${error.kind}`;
  }
  return "bbff_feature.calendar.error_server";
}
