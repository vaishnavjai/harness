/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { MarkdownBlock } from "@/components/markdown/markdown";
import { artifactTitle, type BbffArtifactEntry } from "@/app/lib/bbff-artifacts";
import { t } from "@/i18n";

const COPIED_MS = 1500;

export type BbffArtifactPanelProps = {
  entries: BbffArtifactEntry[];
  /** Entry to show. An unknown id (or null) shows the newest entry. */
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
};

/**
 * Right-hand column of the chat page. Code is plain text in <pre><code>; tables and long answers go
 * through MarkdownBlock, the same renderer (and sanitizer) the assistant messages use.
 */
export function BbffArtifactPanel({ entries, activeId, onSelect, onClose }: BbffArtifactPanelProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const active = entries.find((entry) => entry.id === activeId) ?? entries[entries.length - 1];
  if (!active) return null;
  const { artifact } = active;

  const copy = async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      return; // clipboard blocked: say nothing, the text is still on screen
    }
    setCopiedId(id);
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopiedId(null), COPIED_MS);
  };

  return (
    <aside
      aria-label={t("bbff_feature.artifacts.title")}
      className="flex h-full w-2/5 min-w-72 max-w-2xl shrink-0 flex-col border-l border-border/50 bg-background"
      data-testid="bbff-artifact-panel"
    >
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border/50 px-4">
        <h2 className="text-sm font-semibold">{t("bbff_feature.artifacts.title")}</h2>
        <Button type="button" variant="outline" size="xs" onClick={onClose}>
          {t("bbff_feature.artifacts.close")}
        </Button>
      </header>

      {entries.length > 1 && (
        <div role="tablist" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/50 px-3 py-2">
          {entries.map((entry) => (
            <Button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={entry.id === active.id}
              variant={entry.id === active.id ? "secondary" : "ghost"}
              size="xs"
              onClick={() => onSelect(entry.id)}
              className="max-w-48"
            >
              <span className="truncate">{artifactTitle(entry.artifact)}</span>
            </Button>
          ))}
        </div>
      )}

      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-4">
        {artifact.kind === "code" ? (
          <div>
            <div className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate font-mono" data-testid="bbff-artifact-language">
                {artifact.language}
              </span>
              <Button type="button" variant="outline" size="xs" onClick={() => void copy(active.id, artifact.content)}>
                {copiedId === active.id ? t("bbff_feature.artifacts.copied") : t("bbff_feature.artifacts.copy")}
              </Button>
            </div>
            <pre className="overflow-x-auto rounded-xl border border-border/50 bg-muted/40 p-3 text-xs">
              <code className="block font-mono">{artifact.content}</code>
            </pre>
          </div>
        ) : (
          <MarkdownBlock key={active.id} text={artifact.content} className="text-sm leading-relaxed" />
        )}
      </div>
    </aside>
  );
}
