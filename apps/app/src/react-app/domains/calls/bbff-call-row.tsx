/** @jsxImportSource react */
import { useState } from "react";
import { Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { callErrorKey, describeEndedReason, formatCallDuration, type BbffCall } from "@/app/lib/bbff-calls";
import type { BbffCallPlayback } from "./use-bbff-calls";

/** Local date and time of a call, e.g. "Nov 1, 2026, 3:30 PM". */
export function formatCallTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export type BbffCallRowProps = {
  call: BbffCall;
  /** The loaded recording, only when it belongs to this call. */
  playback: BbffCallPlayback | null;
  onPlay: (call: BbffCall) => void;
};

export function BbffCallRow({ call, playback, onPlay }: BbffCallRowProps) {
  const [showTranscript, setShowTranscript] = useState(false);
  const reason = describeEndedReason(call.endedReason);
  const loading = playback?.status === "loading";

  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border/50 px-3 py-2" data-testid="bbff-call-row" data-call-id={call.id}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm" data-testid="bbff-call-time">{formatCallTime(call.createdAt)}</p>
          <p className="text-xs text-muted-foreground">
            <span data-testid="bbff-call-duration">{formatCallDuration(call.durationSec)}</span>
            {" · "}
            <span data-testid="bbff-call-reason">{t(reason.key, reason.params)}</span>
          </p>
        </div>
        {call.hasAudio && playback?.status !== "ready" && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={loading}
            onClick={() => onPlay(call)}
            className="shrink-0 gap-1"
            data-testid="bbff-call-play"
          >
            {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            {loading ? t("bbff_feature.calls.loading_audio") : t("bbff_feature.calls.play")}
          </Button>
        )}
      </div>

      {playback?.status === "error" && (
        <p className="text-xs text-destructive" role="alert" data-testid="bbff-call-play-error">
          {t("bbff_feature.calls.play_failed", { reason: t(callErrorKey(playback.error)) })}
        </p>
      )}
      {playback?.status === "ready" && playback.url && (
        // The URL is a blob: URL made from the downloaded recording (the app window cancels remote media).
        <audio controls autoPlay src={playback.url} className="w-full" data-testid="bbff-call-audio" />
      )}

      {call.transcript ? (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            className="self-start text-xs text-muted-foreground underline-offset-2 hover:underline"
            aria-expanded={showTranscript}
            onClick={() => setShowTranscript((open) => !open)}
            data-testid="bbff-call-transcript-toggle"
          >
            {showTranscript ? t("bbff_feature.calls.hide_transcript") : t("bbff_feature.calls.show_transcript")}
          </button>
          {showTranscript && (
            // Plain text only: a text node, never HTML or markdown.
            <pre
              className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-3 font-sans text-xs !select-text"
              data-testid="bbff-call-transcript"
            >
              {call.transcript}
            </pre>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("bbff_feature.calls.no_transcript")}</p>
      )}
    </li>
  );
}
