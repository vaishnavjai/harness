/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { startReminderLive } from "./reminder-live";

/** Reminders now live in a tab of the Scheduled page. */
export const REMINDERS_TAB_PATH = "/scheduled/reminders";

/**
 * Mounted once, next to the other BBFF-only app-level hooks. Watches the signed-in user's
 * reminders and shows a toast and an OS notification when one fires. Renders nothing, and does
 * nothing outside BBFF builds or while signed out.
 */
export function BbffReminderListener() {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(
    () => startReminderLive({ openReminders: () => navigateRef.current(REMINDERS_TAB_PATH) }),
    [],
  );

  return null;
}
