/** @jsxImportSource react */
import { createContext, useContext, useMemo, type ReactNode } from "react";
import { Mic } from "lucide-react";
import type { AccessTokenProvider } from "@/app/lib/bbff-session";
import { t } from "@/i18n";
import { useOptionalBbffAuth } from "../cloud/bbff-auth-provider";
import { BbffVoiceOverlay } from "./bbff-voice-overlay";
import { useBbffVoice } from "./use-bbff-voice";
import { useHarnessVoiceTarget } from "./voice-targets";

export type BbffVoiceLaunch = { disabled: boolean; active: boolean; start: () => void };

/** Set by HarnessVoiceProvider; without it (not a BBFF build) there is no voice button. */
export const BbffVoiceLaunchContext = createContext<BbffVoiceLaunch | null>(null);

type HarnessVoiceProviderProps = {
  /** True only in a BBFF managed build. */
  enabled: boolean;
  /** Starts a task from the spoken words when no session is open. */
  createTask: (text: string) => void;
  tokenProvider?: AccessTokenProvider;
  children: ReactNode;
};

/** Voice for the Harness page: one session-wide agent, a slim status bar below the page, no modal. */
export function HarnessVoiceProvider({ enabled, createTask, tokenProvider, children }: HarnessVoiceProviderProps) {
  const signedIn = useOptionalBbffAuth()?.status === "signed_in";
  const available = enabled && signedIn;
  const target = useHarnessVoiceTarget({ available, createTask });
  const voice = useBbffVoice({ target, mode: "harness", init: () => ({}), speakEnabled: true, tokenProvider });
  const { active, enterVoice } = voice;
  const launch = useMemo<BbffVoiceLaunch | null>(
    () => (enabled ? { disabled: !available, active, start: () => void enterVoice() } : null),
    [active, available, enabled, enterVoice],
  );

  return (
    <BbffVoiceLaunchContext.Provider value={launch}>
      {children}
      {enabled && active && (
        <BbffVoiceOverlay
          variant="bar"
          mode={voice.mode}
          userSpeaking={voice.userSpeaking}
          interimText={voice.interimText}
          analyser={voice.analyser}
          notice={voice.notice}
          onExit={voice.exitVoice}
          onRetry={voice.canRetry ? () => void voice.enterVoice() : undefined}
        />
      )}
    </BbffVoiceLaunchContext.Provider>
  );
}

/** The microphone in the composer actions; renders nothing outside a BBFF build. */
export function BbffVoiceMicButton() {
  const launch = useContext(BbffVoiceLaunchContext);
  if (!launch) return null;
  return (
    <button
      type="button"
      onClick={launch.start}
      disabled={launch.disabled}
      aria-label={t("bbff_voice.start")}
      aria-pressed={launch.active}
      title={t("bbff_voice.start")}
      className="inline-flex h-9 max-h-9 w-9 shrink-0 items-center justify-center rounded-full text-gray-10 transition-colors hover:bg-gray-3 disabled:opacity-50"
      data-testid="bbff-voice-mic"
    >
      <Mic size={15} />
    </button>
  );
}
