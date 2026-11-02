/** @jsxImportSource react */
import { useState } from "react";
import { Bot, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { personaErrorKey, type BbffPersona, type BbffPersonaInput } from "@/app/lib/bbff-personas";
import { BbffPersonaEditor, personaAccentClass } from "./bbff-persona-editor";
import { useBbffPersonas, type UseBbffPersonasOptions } from "./use-bbff-personas";

type Editing = { mode: "create" } | { mode: "edit"; persona: BbffPersona } | null;

export type BbffPersonasPageProps = {
  options?: UseBbffPersonasOptions;
};

export function BbffPersonasPage({ options }: BbffPersonasPageProps) {
  const personas = useBbffPersonas(options);
  const [editing, setEditing] = useState<Editing>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handleSave = async (input: BbffPersonaInput) => {
    if (editing?.mode === "edit") {
      await personas.update(editing.persona.id, input);
    } else {
      await personas.create(input);
    }
    setEditing(null);
  };

  const handleDelete = async (persona: BbffPersona) => {
    if (typeof window !== "undefined" && window.confirm) {
      const ok = window.confirm(t("bbff_feature.personas.delete_confirm", { name: persona.name }));
      if (!ok) return;
    }
    setActionError(null);
    try {
      await personas.remove(persona.id);
    } catch (error) {
      setActionError(t(personaErrorKey(error)));
    }
  };

  let body: React.ReactNode;
  if (editing) {
    body = (
      <BbffPersonaEditor
        key={editing.mode === "edit" ? editing.persona.id : "new"}
        initial={editing.mode === "edit" ? editing.persona : undefined}
        onSave={handleSave}
        onCancel={() => setEditing(null)}
      />
    );
  } else if (personas.status === "loading") {
    body = (
      <p className="py-10 text-center text-sm text-muted-foreground" data-testid="bbff-personas-loading">
        {t("bbff_feature.personas.loading")}
      </p>
    );
  } else if (personas.status === "error") {
    body = (
      <div
        className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        data-testid="bbff-personas-error"
      >
        <span>{t(personaErrorKey(personas.error))}</span>
        <Button type="button" variant="outline" size="xs" onClick={personas.reload} className="ml-3 shrink-0">
          {t("bbff_feature.personas.retry")}
        </Button>
      </div>
    );
  } else if (personas.personas.length === 0) {
    body = (
      <div className="flex min-h-[240px] flex-col items-center justify-center p-8 text-center" data-testid="bbff-personas-empty">
        <div className="mb-4 rounded-full bg-muted/50 p-4">
          <Bot className="h-8 w-8 text-muted-foreground/60" />
        </div>
        <p className="max-w-sm text-sm text-muted-foreground">{t("bbff_feature.personas.empty")}</p>
      </div>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-2" data-testid="bbff-personas-list">
        {personas.personas.map((persona) => (
          <li
            key={persona.id}
            className="flex items-center gap-3 rounded-xl border border-border/50 px-3 py-2"
            data-testid="bbff-persona-row"
          >
            <span className="text-xl leading-none" aria-hidden="true">{persona.emoji}</span>
            <span className="min-w-0 flex-1 truncate text-sm">{persona.name}</span>
            <span className={`h-2 w-2 shrink-0 rounded-full ${personaAccentClass(persona.accent)}`} aria-hidden="true" />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                setActionError(null);
                setEditing({ mode: "edit", persona });
              }}
              title={t("bbff_feature.personas.edit")}
              aria-label={`${t("bbff_feature.personas.edit")} ${persona.name}`}
            >
              <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => void handleDelete(persona)}
              title={t("bbff_feature.personas.delete")}
              aria-label={`${t("bbff_feature.personas.delete")} ${persona.name}`}
            >
              <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
            </Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex h-full w-full flex-col bg-background text-foreground" data-testid="bbff-personas-page">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border/50 px-4">
        <div className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-muted-foreground" />
          <h1 className="text-base font-semibold">{t("bbff_feature.personas.title")}</h1>
        </div>
        {!editing && personas.status === "ready" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setActionError(null);
              setEditing({ mode: "create" });
            }}
            className="gap-1 rounded-xl text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("bbff_feature.personas.new")}</span>
          </Button>
        )}
      </header>
      <div className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {actionError && (
            <p className="text-sm text-destructive" role="alert" data-testid="bbff-personas-action-error">
              {actionError}
            </p>
          )}
          {body}
        </div>
      </div>
    </div>
  );
}

export default BbffPersonasPage;
