/** @jsxImportSource react */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Mic } from "lucide-react";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useOptionalBbffAuth } from "../cloud/bbff-auth-provider";
import { BbffVoiceOverlay } from "./bbff-voice-overlay";
import { useBbffVoice, type BbffVoiceMode } from "./use-bbff-voice";
import { useHarnessVoiceTasks, type VoiceTask, type VoiceTaskEngine } from "./harness-voice-tasks";
import { useHarnessChatBrain } from "./voice-targets";

export type BbffVoiceLaunch = { disabled: boolean; active: boolean; start: () => void; end: () => void };

/** Set by HarnessVoiceProvider; without it (not a BBFF build) there is no voice button. */
export const BbffVoiceLaunchContext = createContext<BbffVoiceLaunch | null>(null);

/** What the live screen shows; null while voice is off. `view` is "live" (full screen) or "bar" (slim strip). */
export type BbffVoiceLive = {
  view: "live" | "bar";
  setView: (view: "live" | "bar") => void;
  mode: BbffVoiceMode;
  userSpeaking: boolean;
  interimText: string;
  analyser: AnalyserNode | null;
  notice: string | null;
  exit: () => void;
  retry: (() => void) | undefined;
};
export const BbffVoiceLiveContext = createContext<BbffVoiceLive | null>(null);

/** The voice tasks, oldest first; cards are drawn from it. Empty outside the provider. */
export const BbffVoiceTasksContext = createContext<readonly VoiceTask[]>([]);

type HarnessVoiceProviderProps = {
  /** True only in a BBFF managed build. */
  enabled: boolean;
  /** Runs spoken tasks in background sessions of the selected workspace; null without one. */
  engine: VoiceTaskEngine | null;
  tokenProvider?: AccessTokenProvider;
  children: ReactNode;
};

/** Voice for the Harness page: one session-wide agent; the live screen (HarnessLiveScreen) or, after "Show session", a slim status bar below the page. */
export function HarnessVoiceProvider({ enabled, engine, tokenProvider, children }: HarnessVoiceProviderProps) {
  const signedIn = useOptionalBbffAuth()?.status === "signed_in";
  const available = enabled && signedIn;
  const target = useHarnessVoiceTasks(engine, available);
  const sharedTokenProvider = useMemo(() => tokenProvider ?? getSharedAccessTokenProvider(), [tokenProvider]);
  const brain = useHarnessChatBrain(sharedTokenProvider, available);
  const { attach, tasks } = target;
  // The session on screen becomes a numbered task as voice starts.
  const init = useCallback(() => {
    attach();
    return {};
  }, [attach]);
  const voice = useBbffVoice({ target, brain, mode: "harness", init, speakEnabled: true, tokenProvider: sharedTokenProvider });
  const { active, enterVoice, exitVoice, mode, userSpeaking, interimText, analyser, notice, canRetry } = voice;
  const [view, setView] = useState<"live" | "bar">("live");
  const launch = useMemo<BbffVoiceLaunch | null>(
    () => (enabled ? { disabled: !available, active, start: () => { setView("live"); void enterVoice(); }, end: exitVoice } : null),
    [active, available, enabled, enterVoice, exitVoice],
  );
  const live = useMemo<BbffVoiceLive | null>(
    () => (enabled && active ? { view, setView, mode, userSpeaking, interimText, analyser, notice, exit: exitVoice, retry: canRetry ? () => void enterVoice() : undefined } : null),
    [active, analyser, canRetry, enabled, enterVoice, exitVoice, interimText, mode, notice, userSpeaking, view],
  );

  return (
    <BbffVoiceLaunchContext.Provider value={launch}>
      <BbffVoiceLiveContext.Provider value={live}>
        <BbffVoiceTasksContext.Provider value={tasks}>{children}</BbffVoiceTasksContext.Provider>
        {live && view === "bar" && (
          <BbffVoiceOverlay
            variant="bar"
            mode={mode}
            userSpeaking={userSpeaking}
            interimText={interimText}
            analyser={analyser}
            notice={notice}
            onExit={exitVoice}
            onRetry={live.retry}
            onBackToLive={() => setView("live")}
          />
        )}
      </BbffVoiceLiveContext.Provider>
    </BbffVoiceLaunchContext.Provider>
  );
}

/** The microphone in the composer actions: starts voice, and ends it while voice runs. Nothing outside a BBFF build. */
export function BbffVoiceMicButton() {
  const launch = useContext(BbffVoiceLaunchContext);
  if (!launch) return null;
  const label = t(launch.active ? "bbff_voice.mic_end" : "bbff_voice.start");
  return (
    <button
      type="button"
      onClick={launch.active ? launch.end : launch.start}
      disabled={launch.disabled}
      aria-label={label}
      aria-pressed={launch.active}
      title={label}
      className={cn(
        "inline-flex h-9 max-h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50",
        launch.active ? "bg-primary text-primary-foreground" : "text-gray-10 hover:bg-gray-3",
      )}
      data-testid="bbff-voice-mic"
    >
      <Mic size={15} />
    </button>
  );
}
