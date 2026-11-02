import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import {
  CALENDAR_ACCENTS,
  CALENDAR_ACCENT_KEYS,
  calendarErrorKey,
  type CalendarAccentKey,
  type CalendarItem,
} from "./types";

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 id={titleId} className="text-lg font-medium">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground text-xl leading-none px-2"
            aria-label="Close"
          >
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block mb-3">
      <span className="block text-xs text-muted-foreground mb-1 font-medium">{label}</span>
      {children}
    </label>
  );
}

export const inputClass =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-1 focus:ring-ring transition";

export type CalendarFormProps = {
  calendar?: CalendarItem;
  onSave: (input: { name: string; color: string }) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onClose: () => void;
};

export function CalendarForm({ calendar, onSave, onDelete, onClose }: CalendarFormProps) {
  const [name, setName] = useState(calendar?.name ?? "");
  const [color, setColor] = useState<CalendarAccentKey>((calendar?.color as CalendarAccentKey) ?? "emerald");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), color });
      onClose();
    } catch (err) {
      setError(t(calendarErrorKey(err)));
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!calendar || !onDelete) return;
    const ok = window.confirm(
      t("bbff_feature.calendar.delete_calendar_confirm", { name: calendar.name }),
    );
    if (!ok) return;
    setSaving(true);
    setError(null);
    try {
      await onDelete(calendar.id);
      onClose();
    } catch (err) {
      setError(t(calendarErrorKey(err)));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={
        calendar
          ? t("bbff_feature.calendar.edit_calendar")
          : t("bbff_feature.calendar.new_calendar")
      }
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <p className="p-2.5 rounded-lg text-sm bg-destructive/10 border border-destructive/30 text-destructive" role="alert">
            {error}
          </p>
        )}
        <Field label="Name">
          <input
            name="name"
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            className={inputClass}
          />
        </Field>
        <fieldset className="mb-4">
          <legend className="text-xs text-muted-foreground mb-1 font-medium">Color</legend>
          <div className="flex gap-2">
            {CALENDAR_ACCENT_KEYS.map((k) => (
              <label key={k} className="cursor-pointer">
                <input
                  type="radio"
                  name="color"
                  value={k}
                  checked={color === k}
                  onChange={() => setColor(k)}
                  className="sr-only peer"
                  aria-label={k}
                />
                <span
                  className={`block w-7 h-7 rounded-full ${CALENDAR_ACCENTS[k].swatch} peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring transition`}
                />
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={saving}>
            {t("bbff_feature.calendar.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={saving}>
            {t("bbff_feature.calendar.save")}
          </Button>
        </div>
      </form>

      {calendar && !calendar.is_default && onDelete && (
        <div className="mt-4 border-t border-border pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDelete}
            disabled={saving}
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            {t("bbff_feature.calendar.delete_calendar")}
          </Button>
        </div>
      )}
    </Modal>
  );
}

export type ShareDialogProps = {
  calendar: CalendarItem;
  onShare: (calendarId: string, email: string, role: "viewer" | "editor") => Promise<void>;
  onSetMemberRole: (calendarId: string, userId: string, role: "viewer" | "editor") => Promise<void>;
  onRemoveMember: (calendarId: string, userId: string) => Promise<void>;
  onClose: () => void;
};

export function ShareDialog({
  calendar,
  onShare,
  onSetMemberRole,
  onRemoveMember,
  onClose,
}: ShareDialogProps) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"viewer" | "editor">("viewer");
  const [sharing, setSharing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleShare = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSharing(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await onShare(calendar.id, email.trim(), role);
      setStatusMessage(t("bbff_feature.calendar.share_success", { email: email.trim() }));
      setEmail("");
    } catch (err) {
      setErrorMessage(t(calendarErrorKey(err)));
    } finally {
      setSharing(false);
    }
  };

  const handleRemove = async (memberUserId: string, memberEmail: string) => {
    const ok = window.confirm(t("bbff_feature.calendar.remove_member_confirm", { email: memberEmail }));
    if (!ok) return;
    try {
      await onRemoveMember(calendar.id, memberUserId);
    } catch (err) {
      setErrorMessage(t(calendarErrorKey(err)));
    }
  };

  const handleRoleChange = async (memberUserId: string, newRole: "viewer" | "editor") => {
    try {
      await onSetMemberRole(calendar.id, memberUserId, newRole);
    } catch (err) {
      setErrorMessage(t(calendarErrorKey(err)));
    }
  };

  return (
    <Modal
      title={t("bbff_feature.calendar.share_title", { name: calendar.name })}
      onClose={onClose}
    >
      {statusMessage && (
        <p className="mb-4 p-2.5 rounded-lg text-sm bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400" role="status">
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p className="mb-4 p-2.5 rounded-lg text-sm bg-destructive/10 border border-destructive/30 text-destructive" role="alert">
          {errorMessage}
        </p>
      )}

      <form onSubmit={handleShare} className="flex gap-2 items-end">
        <div className="flex-1">
          <Field label={t("bbff_feature.calendar.share_email_label")}>
            <input
              name="email"
              type="email"
              required
              maxLength={320}
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={inputClass}
            />
          </Field>
        </div>
        <div className="mb-3">
          <select
            name="role"
            value={role}
            onChange={(e) => setRole(e.target.value as "viewer" | "editor")}
            aria-label="Role"
            className={`${inputClass} w-auto`}
          >
            <option value="viewer">{t("bbff_feature.calendar.share_role_viewer")}</option>
            <option value="editor">{t("bbff_feature.calendar.share_role_editor")}</option>
          </select>
        </div>
        <div className="mb-3">
          <Button type="submit" size="sm" disabled={sharing}>
            {t("bbff_feature.calendar.share_submit")}
          </Button>
        </div>
      </form>

      <h3 className="text-xs uppercase tracking-wide text-muted-foreground mt-5 mb-2 font-medium">
        {t("bbff_feature.calendar.people_with_access")}
      </h3>
      {calendar.members.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("bbff_feature.calendar.only_you")}</p>
      ) : (
        <ul className="space-y-2">
          {calendar.members.map((p) => (
            <li key={p.user_id} className="flex items-center gap-2 rounded-lg border border-border p-2">
              <span className="flex-1 truncate text-sm">{p.email}</span>
              <select
                name="role"
                value={p.role}
                aria-label={`Role for ${p.email}`}
                onChange={(e) => handleRoleChange(p.user_id, e.target.value as "viewer" | "editor")}
                className={`${inputClass} w-auto py-1 text-xs`}
              >
                <option value="viewer">{t("bbff_feature.calendar.share_role_viewer")}</option>
                <option value="editor">{t("bbff_feature.calendar.share_role_editor")}</option>
              </select>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => handleRemove(p.user_id, p.email)}
                className="text-xs text-destructive hover:bg-destructive/10"
                aria-label={`Remove ${p.email}`}
              >
                {t("bbff_feature.calendar.remove_member")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
