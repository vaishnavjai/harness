/** @jsxImportSource react */
import { Mic } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { BbffVoiceVisualizer } from "./bbff-voice-visualizer";
import type { BbffVoiceMode } from "./use-bbff-voice";

const RING_BY_MODE: Record<BbffVoiceMode, string> = {
  idle: "ring-border",
  starting: "ring-border animate-pulse",
  listening: "ring-primary/70",
  thinking: "ring-primary/70 animate-pulse",
  speaking: "ring-primary shadow-lg",
};

export const voiceModeLabel = (mode: BbffVoiceMode, userSpeaking: boolean) =>
  userSpeaking && mode === "listening" ? t("bbff_voice.mode_hearing") : t(`bbff_voice.mode_${mode}`);

/** The centre of the voice screens: the orb ringed by mode, the speech visualizer and the mic level bars. */
// The beaver avatar replaces this orb later; keep the props (mode, userSpeaking, analyser) as its inputs.
export function LiveAvatar({ mode, userSpeaking, analyser, avatarText }: { mode: BbffVoiceMode; userSpeaking: boolean; analyser: AnalyserNode | null; avatarText?: string | null }) {
  return (
    <>
      <div
        className={cn("grid size-40 place-items-center rounded-full bg-muted text-6xl ring-2 transition-all duration-500", RING_BY_MODE[mode])}
        role="img"
        aria-label={voiceModeLabel(mode, userSpeaking)}
        data-testid="bbff-live-avatar"
      >
        {avatarText ? <span aria-hidden="true">{avatarText}</span> : <Mic className="size-14 text-muted-foreground" aria-hidden="true" />}
      </div>

      <BbffVoiceVisualizer analyser={analyser} active={mode === "speaking"} />

      {/* Lights up while the speech service hears the user, so they can see the microphone works. */}
      <div
        className="flex h-6 items-end gap-[3px]"
        aria-label={userSpeaking ? t("bbff_voice.mic_activity") : undefined}
        data-testid="bbff-voice-mic-level"
        data-active={userSpeaking ? "true" : "false"}
      >
        {[0, 1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className={cn("w-1.5 rounded-full transition-all", userSpeaking ? "bg-primary" : "bg-muted")}
            style={{ height: userSpeaking ? `${45 + Math.sin(i * 1.3) * 35}%` : "20%" }}
          />
        ))}
      </div>
    </>
  );
}
