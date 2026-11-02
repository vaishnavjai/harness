import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sessionUserId } from "@/app/lib/bbff-personas";
import { getSharedAccessTokenProvider, type AccessTokenProvider } from "@/app/lib/bbff-session";
import { createBbffVoiceApi, voiceErrorKey } from "@/app/lib/bbff-voice-api";
import { t } from "@/i18n";
import type { UseBbffChatResult } from "../bbff-chat/use-bbff-chat";
import { BbffStt, type SttError, type SttState } from "./stt";
import { BbffTts } from "./tts";

// Spoken words that end the voice session. They are matched against the WHOLE finished
// utterance (lower case, punctuation and extra spaces removed), so "don't stop" or "stop
// the timer" do not end it.
const SLEEP_PHRASES = new Set([
  "stop",
  "pause",
  "stop listening",
  "go to sleep",
  "goodbye",
  "bye",
  "that's all",
  "thats all",
  "exit voice",
  "never mind",
  "nevermind",
]);

export function isSleepPhrase(text: string): boolean {
  const normalized = text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[.,!?;:]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return SLEEP_PHRASES.has(normalized);
}

export type BbffVoiceMode = "idle" | "starting" | "listening" | "thinking" | "speaking";

export type BbffVoiceChat = Pick<
  UseBbffChatResult,
  "sendMessage" | "stopStreaming" | "subscribeAssistantText" | "streaming" | "authStatus"
>;

export type UseBbffVoiceOptions = {
  /** The BBFF chat the voice session talks through: every utterance goes out through its sendMessage. */
  chat: BbffVoiceChat;
  /** Text of the chat's current error line, shown in the overlay too (the chat page is behind it). */
  chatErrorText?: string | null;
  /** False when the selected persona has voice turned off: nothing is spoken and a running session ends. */
  speakEnabled: boolean;
  /** The same provider the chat uses; defaults to the shared one. */
  tokenProvider?: AccessTokenProvider;
};

export type UseBbffVoiceResult = {
  active: boolean;
  mode: BbffVoiceMode;
  /** True while the speech service hears the user talking. */
  userSpeaking: boolean;
  interimText: string;
  /** One short line: a limit, "voice isn't set up", a microphone problem, or the chat's own error. */
  notice: string | null;
  analyser: AnalyserNode | null;
  /** Listening could not start or was lost: enterVoice() tries again (even while the last sentence is still playing). */
  canRetry: boolean;
  /** Call it from the click handler (the audio context and the microphone prompt need the user gesture). Calling it again after a failed start retries. */
  enterVoice: () => Promise<void>;
  /** Safe to call at any time; a later wake-word job can call it too. */
  exitVoice: () => void;
};

function sttErrorKey(error: unknown): string {
  const failure = error as Partial<SttError> | null;
  if (failure?.reason === "voice") return voiceErrorKey(failure.voiceError);
  if (failure?.reason) return `bbff_voice.error_${failure.reason}`;
  return "bbff_voice.error_server";
}

export function useBbffVoice(options: UseBbffVoiceOptions): UseBbffVoiceResult {
  const tokenProvider = useMemo(
    () => options.tokenProvider ?? getSharedAccessTokenProvider(),
    [options.tokenProvider],
  );
  const api = useMemo(() => createBbffVoiceApi({ tokenProvider }), [tokenProvider]);

  const [active, setActive] = useState(false);
  const [sttState, setSttState] = useState<SttState>("idle");
  const [interimText, setInterimText] = useState("");
  const [userSpeaking, setUserSpeaking] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);

  const chatRef = useRef(options.chat);
  chatRef.current = options.chat;
  const speakEnabledRef = useRef(options.speakEnabled);
  speakEnabledRef.current = options.speakEnabled;
  const activeRef = useRef(false);
  const sttStateRef = useRef<SttState>("idle");
  /** An utterance that arrived while the previous reply was still streaming; sent once that reply is stopped. */
  const pendingRef = useRef<string | null>(null);
  const userIdRef = useRef<string | null>(null);
  const exitRef = useRef<() => void>(() => undefined);
  const utteranceRef = useRef<(text: string) => void>(() => undefined);
  const speechStartRef = useRef<() => void>(() => undefined);

  const tts = useMemo(
    () =>
      new BbffTts(api, {
        onPlaying: setPlaying,
        onError: (error) => setNotice(t(voiceErrorKey(error))),
      }),
    [api],
  );
  const stt = useMemo(
    () =>
      new BbffStt(api, {
        onState: (state) => {
          sttStateRef.current = state;
          setSttState(state);
        },
        onInterim: setInterimText,
        onUtterance: (text) => utteranceRef.current(text),
        onSpeechStart: () => speechStartRef.current(),
        onSpeechEnd: () => setUserSpeaking(false),
        onError: (error) => {
          setInterimText("");
          setUserSpeaking(false);
          setNotice(t(sttErrorKey(error)));
        },
      }),
    [api],
  );

  // A finished utterance: a sleep phrase ends the session, anything else goes through the normal chat send.
  utteranceRef.current = (text) => {
    if (!activeRef.current) return;
    if (isSleepPhrase(text)) {
      exitRef.current();
      return;
    }
    if (chatRef.current.streaming) {
      // The previous reply is still coming in: stop it, then send this one once the chat has settled.
      pendingRef.current = pendingRef.current ? `${pendingRef.current} ${text}` : text;
      tts.interrupt();
      chatRef.current.stopStreaming();
      return;
    }
    void chatRef.current.sendMessage(text);
  };

  // Barge-in: the user starts talking while the assistant is audible -> silence it and stop the reply.
  speechStartRef.current = () => {
    setUserSpeaking(true);
    if (!activeRef.current || !tts.isPlaying) return;
    tts.interrupt();
    if (chatRef.current.streaming) chatRef.current.stopStreaming();
  };

  const streaming = options.chat.streaming;
  useEffect(() => {
    if (streaming || pendingRef.current === null || !activeRef.current) return;
    const text = pendingRef.current;
    pendingRef.current = null;
    void chatRef.current.sendMessage(text);
  }, [streaming]);

  const exitVoice = useCallback(() => {
    const wasActive = activeRef.current;
    activeRef.current = false;
    pendingRef.current = null;
    userIdRef.current = null;
    stt.stop();
    tts.dispose(); // silence, and give the audio context back; the next session makes a new one inside its click
    setAnalyser(null);
    if (wasActive && chatRef.current.streaming) chatRef.current.stopStreaming();
    sttStateRef.current = "idle";
    setSttState("idle");
    setActive(false);
    setInterimText("");
    setUserSpeaking(false);
    setNotice(null);
  }, [stt, tts]);
  exitRef.current = exitVoice;

  const enterVoice = useCallback(async () => {
    if (activeRef.current && sttStateRef.current !== "error") return;
    activeRef.current = true;
    sttStateRef.current = "starting";
    setSttState("starting");
    setActive(true);
    setNotice(null);
    setInterimText("");
    setUserSpeaking(false);
    tts.reset();
    tts.setEnabled(speakEnabledRef.current);
    try {
      // The first, synchronous part of this call runs inside the click handler.
      await tts.ensureContext();
      setAnalyser(tts.analyser);
    } catch {
      setNotice(t("bbff_voice.error_audio_unavailable"));
    }
    const session = await tokenProvider.getSession().catch(() => null);
    if (!activeRef.current) return;
    const userId = sessionUserId(session);
    if (!userId) {
      exitRef.current();
      return;
    }
    userIdRef.current = userId;
    try {
      await stt.start();
    } catch (error) {
      if (activeRef.current) setNotice(t(sttErrorKey(error)));
    }
  }, [stt, tts, tokenProvider]);

  // The streamed reply goes to the speaker, sentence by sentence.
  const { subscribeAssistantText } = options.chat;
  useEffect(() => {
    if (!active) return undefined;
    return subscribeAssistantText((event) => {
      if (event.type === "start") {
        tts.beginReply();
        if (sttStateRef.current === "listening" && !tts.isBlocked) setNotice(null);
      } else if (event.type === "delta") {
        tts.pushText(event.text);
      } else if (event.type === "end") {
        tts.flush();
      } else {
        tts.interrupt();
      }
    });
  }, [active, subscribeAssistantText, tts]);

  // Signed out, a different user, or a persona without voice: everything stops.
  const authStatus = options.chat.authStatus;
  useEffect(() => {
    if (active && authStatus !== "signed_in") exitRef.current();
  }, [active, authStatus]);

  useEffect(() => {
    tts.setEnabled(options.speakEnabled);
    if (active && !options.speakEnabled) exitRef.current();
  }, [active, options.speakEnabled, tts]);

  useEffect(() => {
    if (!active) return undefined;
    return tokenProvider.subscribe((session) => {
      const next = sessionUserId(session);
      if (next === null) {
        exitRef.current();
      } else if (userIdRef.current !== null && next !== userIdRef.current) {
        exitRef.current();
      }
    });
  }, [active, tokenProvider]);

  // The window is closing or reloading.
  useEffect(() => {
    if (!active) return undefined;
    const stop = () => exitRef.current();
    window.addEventListener("pagehide", stop);
    window.addEventListener("beforeunload", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("beforeunload", stop);
    };
  }, [active]);

  // Leaving the page (route change) or replacing the engines releases the microphone and the audio context.
  useEffect(
    () => () => {
      activeRef.current = false;
      stt.stop();
      tts.dispose();
    },
    [stt, tts],
  );

  let mode: BbffVoiceMode = "idle";
  if (active) {
    if (playing) mode = "speaking";
    else if (streaming) mode = "thinking";
    else if (sttState === "listening") mode = "listening";
    else if (sttState === "starting") mode = "starting";
  }

  return {
    active,
    mode,
    userSpeaking,
    interimText,
    notice: notice ?? (active ? (options.chatErrorText ?? null) : null),
    analyser,
    canRetry: active && sttState === "error",
    enterVoice,
    exitVoice,
  };
}
