/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { LiveAvatar, voiceModeLabel } from "./live-avatar";
import type { BbffVoiceMode } from "./use-bbff-voice";

export type BbffVoiceOverlayProps = {
  mode: BbffVoiceMode;
  userSpeaking: boolean;
  interimText: string;
  analyser: AnalyserNode | null;
  notice: string | null;
  /** The persona's emoji; the microphone icon when there is none. */
  avatarText?: string | null;
  onExit: () => void;
  /** Offered with the notice when listening could not start. */
  onRetry?: () => void;
  /** "bar": a slim status strip (no modal, no Escape key) for screens whose own buttons must stay usable. */
  variant?: "overlay" | "bar";
  /** Bar only: returns to the live screen. */
  onBackToLive?: () => void;
};

/** Covers the BBFF Chat page (not the window chrome) while a voice session runs. Escape or the button ends it. */
export function BbffVoiceOverlay({
  mode,
  userSpeaking,
  interimText,
  analyser,
  notice,
  avatarText,
  onExit,
  onRetry,
  variant = "overlay",
  onBackToLive,
}: BbffVoiceOverlayProps) {
  const bar = variant === "bar";
  const exitButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (bar) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onExit();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [bar, onExit]);

  useEffect(() => {
    if (!bar) exitButtonRef.current?.focus();
  }, [bar]);

  const label = voiceModeLabel(mode, userSpeaking);

  if (bar) {
    return (
      <div
        role="status"
        aria-label={t("bbff_voice.bar_label")}
        className="flex h-10 shrink-0 items-center gap-3 border-t border-border/50 bg-background px-4 text-sm text-foreground"
        data-testid="bbff-voice-bar"
      >
        <span
          className={cn("inline-block size-2 shrink-0 rounded-full", mode === "idle" ? "bg-muted-foreground/40" : "bg-primary", mode === "speaking" && "animate-pulse")}
          aria-hidden="true"
        />
        <span className="shrink-0 text-muted-foreground" data-testid="bbff-voice-mode">{label}</span>
        <span className="min-w-0 flex-1 truncate text-foreground/80" data-testid="bbff-voice-interim">{notice ?? interimText}</span>
        {notice && onRetry && (
          <Button type="button" variant="outline" size="xs" onClick={onRetry} className="shrink-0">
            {t("bbff_voice.retry")}
          </Button>
        )}
        {onBackToLive && (
          <Button type="button" variant="outline" size="xs" onClick={onBackToLive} className="shrink-0" data-testid="bbff-voice-back-to-live">
            {t("bbff_voice.back_to_live")}
          </Button>
        )}
        <Button type="button" variant="outline" size="xs" onClick={onExit} className="shrink-0 gap-1" aria-label={t("bbff_voice.exit_label")} data-testid="bbff-voice-exit">
          <X className="h-3.5 w-3.5" />
          <span>{t("bbff_voice.exit")}</span>
        </Button>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("bbff_voice.overlay_label")}
      className="absolute inset-0 z-20 flex flex-col bg-background text-foreground"
      data-testid="bbff-voice-overlay"
    >
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border/50 px-4">
        <span className="flex items-center gap-2 text-sm">
          <span
            className={cn("inline-block size-2 rounded-full", mode === "idle" ? "bg-muted-foreground/40" : "bg-primary")}
            aria-hidden="true"
          />
          <span className="font-medium">{t("bbff_voice.title")}</span>
          <span className="text-muted-foreground" data-testid="bbff-voice-mode">
            {label}
          </span>
        </span>
        <Button
          ref={exitButtonRef}
          type="button"
          variant="outline"
          size="sm"
          onClick={onExit}
          className="gap-1 rounded-xl text-xs"
          aria-label={t("bbff_voice.exit_label")}
          data-testid="bbff-voice-exit"
        >
          <X className="h-3.5 w-3.5" />
          <span>{t("bbff_voice.exit")}</span>
        </Button>
      </header>

      {notice && (
        <div
          role="status"
          className="mx-4 mt-4 flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
          data-testid="bbff-voice-notice"
        >
          <span>{notice}</span>
          {onRetry && (
            <Button type="button" variant="outline" size="xs" onClick={onRetry} className="shrink-0">
              {t("bbff_voice.retry")}
            </Button>
          )}
        </div>
      )}

      <section className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 p-6">
        <LiveAvatar mode={mode} userSpeaking={userSpeaking} analyser={analyser} avatarText={avatarText} />

        <p
          className="min-h-10 max-w-xl text-center text-lg leading-snug text-foreground/90"
          aria-live="polite"
          data-testid="bbff-voice-interim"
        >
          {interimText || (mode === "listening" ? t("bbff_voice.prompt") : " ")}
        </p>
      </section>
    </div>
  );
}
