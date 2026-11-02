/** @jsxImportSource react */
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import {
  PERSONA_ACCENTS,
  personaErrorKey,
  validatePersonaInput,
  type BbffPersona,
  type BbffPersonaInput,
  type PersonaAccent,
  type PersonaField,
} from "@/app/lib/bbff-personas";

/** Accent key -> the app's own colour scale (step 9 = solid swatch). */
export const PERSONA_ACCENT_CLASS: Record<PersonaAccent, string> = {
  emerald: "bg-jade-9",
  sky: "bg-sky-9",
  violet: "bg-violet-9",
  amber: "bg-amber-9",
  rose: "bg-ruby-9",
};

export function personaAccentClass(accent: string): string {
  return PERSONA_ACCENT_CLASS[accent as PersonaAccent] ?? PERSONA_ACCENT_CLASS.emerald;
}

export type BbffPersonaEditorProps = {
  initial?: BbffPersona;
  onSave: (input: BbffPersonaInput) => Promise<void>;
  onCancel: () => void;
};

const fieldClass =
  "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-1 focus:ring-ring aria-invalid:border-destructive";

export function BbffPersonaEditor({ initial, onSave, onCancel }: BbffPersonaEditorProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [emoji, setEmoji] = useState(initial?.emoji ?? "🤖");
  const [accent, setAccent] = useState<PersonaAccent>(initial?.accent ?? "emerald");
  const [instructions, setInstructions] = useState(initial?.instructions ?? "");
  const [greeting, setGreeting] = useState(initial?.greeting ?? "");
  const [voiceEnabled, setVoiceEnabled] = useState(initial?.voice_enabled ?? true);
  const [invalid, setInvalid] = useState<PersonaField[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const result = validatePersonaInput({ name, emoji, accent, instructions, greeting, voice_enabled: voiceEnabled });
    if (!result.ok) {
      setInvalid(result.fields);
      return;
    }
    setInvalid([]);
    setError(null);
    setSaving(true);
    try {
      await onSave(result.value);
    } catch (err) {
      setError(t(personaErrorKey(err)));
      setSaving(false);
    }
  };

  const fieldError = (field: PersonaField) =>
    invalid.includes(field) ? (
      <p className="mt-1 text-xs text-destructive" data-testid={`bbff-persona-invalid-${field}`}>
        {t(`bbff_feature.personas.invalid_${field}`)}
      </p>
    ) : null;

  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-4 rounded-2xl border border-border/50 p-4"
      data-testid="bbff-persona-editor"
    >
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <span className="text-xl leading-none" aria-hidden="true">{emoji}</span>
        {t(initial ? "bbff_feature.personas.editor_edit" : "bbff_feature.personas.editor_new")}
      </h2>

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("bbff_feature.personas.field_name")}
        <input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder={t("bbff_feature.personas.field_name_placeholder")}
          aria-invalid={invalid.includes("name") || undefined}
          className={fieldClass}
        />
        {fieldError("name")}
      </label>

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("bbff_feature.personas.field_emoji")}
        <input
          name="emoji"
          value={emoji}
          onChange={(e) => setEmoji(e.target.value)}
          maxLength={8}
          aria-invalid={invalid.includes("emoji") || undefined}
          className={cn(fieldClass, "w-20 text-center text-lg")}
        />
        {fieldError("emoji")}
      </label>

      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{t("bbff_feature.personas.field_accent")}</span>
        <div className="flex gap-2" role="group" aria-label={t("bbff_feature.personas.field_accent")}>
          {PERSONA_ACCENTS.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setAccent(key)}
              aria-pressed={accent === key}
              aria-label={t(`bbff_feature.personas.accent_${key}`)}
              title={t(`bbff_feature.personas.accent_${key}`)}
              className={cn(
                "h-7 w-7 rounded-full transition",
                PERSONA_ACCENT_CLASS[key],
                accent === key ? "ring-2 ring-ring ring-offset-2 ring-offset-background" : "opacity-60 hover:opacity-100",
              )}
            />
          ))}
        </div>
        {fieldError("accent")}
      </div>

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("bbff_feature.personas.field_instructions")}
        <span className="text-[11px] text-muted-foreground/70">{t("bbff_feature.personas.field_instructions_hint")}</span>
        <textarea
          name="instructions"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          maxLength={4000}
          rows={6}
          aria-invalid={invalid.includes("instructions") || undefined}
          className={cn(fieldClass, "resize-y")}
        />
        <span className="self-end text-[11px]">{instructions.length} / 4000</span>
        {fieldError("instructions")}
      </label>

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        {t("bbff_feature.personas.field_greeting")}
        <span className="text-[11px] text-muted-foreground/70">{t("bbff_feature.personas.field_greeting_hint")}</span>
        <textarea
          name="greeting"
          value={greeting}
          onChange={(e) => setGreeting(e.target.value)}
          maxLength={500}
          rows={2}
          aria-invalid={invalid.includes("greeting") || undefined}
          className={cn(fieldClass, "resize-y")}
        />
        {fieldError("greeting")}
      </label>

      <label className="flex items-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          name="voice_enabled"
          checked={voiceEnabled}
          onChange={(e) => setVoiceEnabled(e.target.checked)}
          className="h-4 w-4"
        />
        {t("bbff_feature.personas.field_voice")}
      </label>

      {error && (
        <p className="text-sm text-destructive" role="alert" data-testid="bbff-persona-save-error">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={saving}>
          {t("bbff_feature.personas.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving
            ? t("bbff_feature.personas.saving")
            : t(initial ? "bbff_feature.personas.save" : "bbff_feature.personas.create")}
        </Button>
      </div>
    </form>
  );
}
