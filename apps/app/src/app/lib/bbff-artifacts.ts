import { t } from "../../i18n";
import type { BbffMessage } from "./bbff-chat-store";

/** An answer with more lines than this opens as a "long answer". */
export const LONG_LINE_THRESHOLD = 20;

export type BbffArtifact =
  | { kind: "code"; language: string; content: string }
  | { kind: "table"; content: string }
  | { kind: "longform"; content: string };

export type BbffArtifactEntry = { id: string; artifact: BbffArtifact };

// Port of the web app's detectArtifact. The fence runs from the first ``` plus an info string to the next ```.
const FENCE_RE = /```([^\n`]*)\n([\s\S]*?)```/;
const OPEN_FENCE_LINE_RE = /^[ \t]*```/m;
const TABLE_DIVIDER_RE = /^\s*\|?\s*:?-{2,}/;

/**
 * Decides whether an assistant message is worth opening in the panel, and what to show.
 * Order: first fenced code block, then a markdown table, then a long answer (> 20 lines).
 * Pure, and safe on text that is still streaming: while a fence is open there is no artifact at all.
 */
export function detectArtifact(text: string): BbffArtifact | null {
  if (!text) return null;
  const normalized = text.replace(/\r\n?/g, "\n");

  const fence = FENCE_RE.exec(normalized);
  if (fence) {
    return { kind: "code", language: fence[1]!.trim() || "text", content: fence[2]!.replace(/\n$/, "") };
  }
  // A fence was opened and not closed yet: wait for the closing fence rather than show a half answer.
  if (OPEN_FENCE_LINE_RE.test(normalized)) return null;

  const lines = normalized.trimEnd().split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i]!.includes("|") && lines[i + 1]!.includes("|") && TABLE_DIVIDER_RE.test(lines[i + 1]!)) {
      return { kind: "table", content: normalized };
    }
  }

  if (lines.length > LONG_LINE_THRESHOLD) return { kind: "longform", content: normalized };
  return null;
}

/** "Code · <language>", "Table" or "Long answer". Read at render time so it follows the app language. */
export function artifactTitle(artifact: BbffArtifact): string {
  switch (artifact.kind) {
    // The language comes from model output, so it is appended here and never passed through t() placeholders.
    case "code":
      return `${t("bbff_feature.artifacts.title_code")} · ${artifact.language}`;
    case "table":
      return t("bbff_feature.artifacts.title_table");
    case "longform":
      return t("bbff_feature.artifacts.title_longform");
  }
}

/**
 * The artifacts of a chat, in message order. An assistant message that is still streaming has none,
 * so a code block cannot flicker into a long answer while it arrives.
 */
export function artifactEntries(messages: readonly BbffMessage[], streaming: boolean): BbffArtifactEntry[] {
  const entries: BbffArtifactEntry[] = [];
  messages.forEach((message, index) => {
    if (message.role !== "assistant" || (streaming && index === messages.length - 1)) return;
    const artifact = detectArtifact(message.content);
    if (artifact) entries.push({ id: message.id, artifact });
  });
  return entries;
}
