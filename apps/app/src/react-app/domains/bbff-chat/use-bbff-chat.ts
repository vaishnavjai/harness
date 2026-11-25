/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  chatPersonaId,
  openBbffChatStore,
  type BbffChatStore,
  type BbffChatSummary,
  type BbffMessage,
} from "@/app/lib/bbff-chat-store";
import { isPersonaId } from "@/app/lib/bbff-personas";
import {
  bbffChatEndpoint,
  describeBbffError,
  getSharedAccessTokenProvider,
  type AccessTokenProvider,
  type BbffUiError,
} from "@/app/lib/bbff-session";
import { streamBbffChat, type BbffStreamErrorKind } from "@/app/lib/bbff-stream-client";
import { isSupabaseConfigured, readSupabaseConfig } from "@/app/lib/supabase-config";
import { bbffChatSync } from "@/app/lib/bbff-chat-sync";
import {
  bbffChatReducer,
  createInitialBbffChatState,
  type BbffChatState,
} from "./bbff-chat-state";

export type UseBbffChatOptions = {
  chatId?: string | null;
  onChatCreated?: (chatId: string) => void;
  /** Opens the chat store of the signed-in user (null while nobody is signed in). */
  storeFor?: (userId: string | null) => BbffChatStore;
  tokenProvider?: AccessTokenProvider;
  /** Called when the server says the selected persona no longer exists (e.g. to reload the picker list). */
  onPersonaMissing?: () => void;
};

export type BbffAuthStatus = "loading" | "signed_in" | "not_signed_in" | "not_configured";

/** What a listener of the assistant's streamed reply is told, in order: start, delta..., then end or abort. */
export type BbffAssistantTextEvent =
  | { type: "start" }
  | { type: "delta"; text: string }
  | { type: "end" }
  | { type: "abort" };

export type UseBbffChatResult = {
  messages: BbffMessage[];
  streaming: boolean;
  error: BbffUiError | null;
  chats: BbffChatSummary[];
  currentChatId: string | null;
  authStatus: BbffAuthStatus;
  authNotice: string | null;
  /** Persona of the current chat (or of the next new chat); null = no persona. */
  personaId: string | null;
  selectPersona: (bbffId: string | null) => void;
  /** `recordUser: false` = the user line is stored elsewhere (voice): only the assistant reply is added. */
  sendMessage: (text: string, options?: { recordUser?: boolean }) => Promise<void>;
  /** Stores a spoken line in the open chat (creating one if needed); held back while a reply streams. */
  appendVoiceTurn: (role: "user" | "assistant", text: string) => void;
  stopStreaming: () => void;
  /** Hears each streamed piece of the reply to a message sent with sendMessage (used by voice). Returns the unsubscribe. */
  subscribeAssistantText: (listener: (event: BbffAssistantTextEvent) => void) => () => void;
  retryLast: () => Promise<void>;
  selectChat: (chatId: string) => void;
  newChat: () => void;
  deleteChat: (chatId: string) => void;
};

function visibleChats(store: BbffChatStore): BbffChatSummary[] {
  return store.listChats().filter((summary) => summary.hasMessages ?? (store.getChat(summary.id)?.messages.length ?? 0) > 0);
}

export function useBbffChat(options?: UseBbffChatOptions): UseBbffChatResult {
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [storeFor] = useState(() => options?.storeFor ?? openBbffChatStore);
  const store = useMemo(() => storeFor(ownerId), [ownerId, storeFor]);

  const [internalChatId, setInternalChatId] = useState<string | null>(options?.chatId ?? null);
  const requestedChatId = options?.chatId !== undefined ? options.chatId : internalChatId;
  const currentChatId = useMemo(
    () => (requestedChatId !== null && store.listChats().some((summary) => summary.id === requestedChatId) ? requestedChatId : null),
    [requestedChatId, store],
  );

  const [chats, setChats] = useState<BbffChatSummary[]>(() => visibleChats(store));
  const [listedStore, setListedStore] = useState(store);
  if (listedStore !== store) {
    setListedStore(store);
    setChats(visibleChats(store));
  }
  const [authStatus, setAuthStatus] = useState<BbffAuthStatus>("loading");
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [state, dispatch] = useReducer(
    bbffChatReducer,
    undefined,
    () => {
      if (currentChatId) {
        const loaded = store.getChat(currentChatId);
        if (loaded) {
          return createInitialBbffChatState(loaded.messages);
        }
      }
      return createInitialBbffChatState();
    },
  );

  const [personaId, setPersonaId] = useState<string | null>(() =>
    currentChatId ? chatPersonaId(store.getChat(currentChatId)) : store.getLastPersona(),
  );

  const assistantListenersRef = useRef(new Set<(event: BbffAssistantTextEvent) => void>());
  const emitAssistant = useCallback((event: BbffAssistantTextEvent) => {
    for (const listener of Array.from(assistantListenersRef.current)) {
      try {
        listener(event);
      } catch {
        // A listener that throws must not break the chat.
      }
    }
  }, []);
  const subscribeAssistantText = useCallback((listener: (event: BbffAssistantTextEvent) => void) => {
    assistantListenersRef.current.add(listener);
    return () => {
      assistantListenersRef.current.delete(listener);
    };
  }, []);

  const abortControllerRef = useRef<AbortController | null>(null);
  const accumulatedTextRef = useRef<string>("");
  const selfCreatedChatIdRef = useRef<string | null>(null);
  const activeChatIdRef = useRef<string | null>(currentChatId);
  activeChatIdRef.current = currentChatId;

  const storeRef = useRef(store);
  storeRef.current = store;
  const refreshChats = useCallback(() => {
    setChats(visibleChats(storeRef.current));
  }, []);

  useEffect(() => {
    if (authStatus !== "signed_in") return;
    let last = Date.now();
    const refresh = () => { void bbffChatSync.pull().then(refreshChats); };
    refresh();
    const onFocus = () => {
      if (Date.now() - last < 15_000) return;
      last = Date.now();
      refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [authStatus, refreshChats, store]);

  useEffect(() => {
    if (authStatus === "signed_in" && currentChatId) {
      void bbffChatSync.fetchMessages(currentChatId).then(refreshChats);
    }
  }, [authStatus, currentChatId, refreshChats]);

  // Auth checking and subscription
  useEffect(() => {
    let cancelled = false;

    const checkAuth = async () => {
      const config = readSupabaseConfig();
      if (!isSupabaseConfigured(config)) {
        if (!cancelled) {
          setAuthStatus("not_configured");
          setAuthNotice("Supabase is not configured.");
        }
        return;
      }

      try {
        const token = await tokenProvider.getToken();
        const session = token ? await tokenProvider.getSession() : null;
        if (!cancelled) {
          setOwnerId(session?.user?.id ?? null);
          if (token) {
            setAuthStatus("signed_in");
            setAuthNotice(null);
          } else {
            setAuthStatus("not_signed_in");
            setAuthNotice("Please sign in to chat.");
          }
        }
      } catch {
        if (!cancelled) {
          setAuthStatus("not_signed_in");
          setAuthNotice("Please sign in to chat.");
        }
      }
    };

    void checkAuth();

    const unsubscribe = tokenProvider.subscribe((session) => {
      if (cancelled) return;
      setOwnerId(session?.user?.id ?? null);
      const config = readSupabaseConfig();
      if (!isSupabaseConfigured(config)) {
        setAuthStatus("not_configured");
        setAuthNotice("Supabase is not configured.");
      } else if (session?.accessToken) {
        setAuthStatus("signed_in");
        setAuthNotice(null);
      } else {
        setAuthStatus("not_signed_in");
        setAuthNotice("Please sign in to chat.");
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [tokenProvider]);

  // Sync state when currentChatId changes
  useEffect(() => {
    if (currentChatId !== null && currentChatId === selfCreatedChatIdRef.current) {
      selfCreatedChatIdRef.current = null;
      return;
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      emitAssistant({ type: "abort" });
    }
    if (currentChatId) {
      const loaded = store.getChat(currentChatId);
      dispatch({ type: "load", messages: loaded ? loaded.messages : [] });
      setPersonaId(chatPersonaId(loaded));
    } else {
      dispatch({ type: "load", messages: [] });
      setPersonaId(store.getLastPersona());
    }
  }, [currentChatId, emitAssistant, store]);

  const selectPersona = useCallback(
    (bbffId: string | null) => {
      const next = isPersonaId(bbffId) ? bbffId : null;
      setPersonaId(next);
      store.setLastPersona(next);
      const chatId = activeChatIdRef.current;
      if (chatId) store.setChatPersona(chatId, next);
      if (chatId) void bbffChatSync.syncChat(chatId);
    },
    [store],
  );

  const handleStreamError = useCallback(
    (kind: BbffStreamErrorKind, chatId: string, sentPersonaId: string | null) => {
      if (kind === "persona_not_found" && sentPersonaId) {
        // The persona was deleted (or is not this user's): drop it everywhere it is remembered.
        if (chatPersonaId(store.getChat(chatId)) === sentPersonaId) store.setChatPersona(chatId, null);
        if (store.getLastPersona() === sentPersonaId) store.setLastPersona(null);
        setPersonaId((current) => (current === sentPersonaId ? null : current));
        options?.onPersonaMissing?.();
      }
      dispatch({ type: "error", error: describeBbffError(kind) });
      abortControllerRef.current = null;
      emitAssistant({ type: "abort" });
    },
    [emitAssistant, options, store],
  );

  const stopStreaming = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      emitAssistant({ type: "abort" });
    }
    const accumulated = accumulatedTextRef.current.trim();
    accumulatedTextRef.current = "";
    const targetChatId = activeChatIdRef.current;
    if (accumulated.length > 0 && targetChatId) {
      const stoppedChat = store.appendMessage(targetChatId, {
        role: "assistant",
        content: accumulated,
      });
      const partialId = stoppedChat?.messages.at(-1)?.id;
      if (partialId && ownerId) bbffChatSync.markLocalOnly(ownerId, targetChatId, partialId);
      void bbffChatSync.syncChat(targetChatId);
      refreshChats();
    }
    dispatch({ type: "stop" });
  }, [emitAssistant, ownerId, refreshChats, store]);

  const ensureChatId = useCallback((sentPersonaId: string | null): string | null => {
    let chatId = activeChatIdRef.current;
    if (!chatId) {
      const created = store.createChat({ bbffId: sentPersonaId });
      if (!created) return null;
      chatId = created.id;
      selfCreatedChatIdRef.current = chatId;
      setInternalChatId(chatId);
      activeChatIdRef.current = chatId;
      options?.onChatCreated?.(chatId);
    }
    return chatId;
  }, [options, store]);

  const voiceTurnsRef = useRef<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const flushVoiceTurns = useCallback(() => {
    if (voiceTurnsRef.current.length === 0) return;
    const chatId = ensureChatId(personaId);
    if (!chatId) return;
    const turns = voiceTurnsRef.current.splice(0);
    for (const turn of turns) store.appendMessage(chatId, turn);
    void bbffChatSync.syncChat(chatId);
    refreshChats();
    dispatch({ type: "load", messages: store.getChat(chatId)?.messages ?? [] });
  }, [ensureChatId, personaId, refreshChats, store]);
  const appendVoiceTurn = useCallback((role: "user" | "assistant", text: string) => {
    const content = text.trim();
    if (!content) return;
    voiceTurnsRef.current.push({ role, content });
    // A load while a reply streams would drop its placeholder: wait for the stream to end.
    if (!abortControllerRef.current) flushVoiceTurns();
  }, [flushVoiceTurns]);
  useEffect(() => {
    if (!state.streaming) flushVoiceTurns();
  }, [flushVoiceTurns, state.streaming]);

  const sendMessage = useCallback(
    async (text: string, sendOptions?: { recordUser?: boolean }) => {
      const trimmed = text.trim();
      if (!trimmed || state.streaming) {
        return;
      }

      const config = readSupabaseConfig();
      if (!isSupabaseConfigured(config)) {
        dispatch({
          type: "error",
          error: { text: "Supabase is not configured.", needsSignIn: false },
        });
        return;
      }

      let token: string | null = null;
      try {
        token = await tokenProvider.getToken();
      } catch {
        token = null;
      }

      if (!token) {
        dispatch({
          type: "error",
          error: {
            text: "Your session has ended. Please sign in again.",
            needsSignIn: true,
          },
        });
        return;
      }

      const sentPersonaId = personaId;
      const targetChatId = ensureChatId(sentPersonaId);
      if (!targetChatId) {
        dispatch({
          type: "error",
          error: { text: "Your session has ended. Please sign in again.", needsSignIn: true },
        });
        return;
      }
      const recordUser = sendOptions?.recordUser !== false;

      if (recordUser) {
        // Persist user message at once
        store.appendMessage(targetChatId, {
          role: "user",
          content: trimmed,
        });
        void bbffChatSync.syncChat(targetChatId);
      }
      store.setLastPersona(sentPersonaId);
      refreshChats();

      // "retry" adds only the assistant placeholder: the user line is already stored.
      dispatch(recordUser ? { type: "send", userMessage: trimmed } : { type: "retry" });

      const controller = new AbortController();
      abortControllerRef.current = controller;
      accumulatedTextRef.current = "";
      emitAssistant({ type: "start" });

      try {
        await streamBbffChat({
          endpoint: bbffChatEndpoint(config),
          getToken: () => tokenProvider.getToken(),
          message: trimmed,
          sessionId: targetChatId,
          ...(sentPersonaId ? { bbffId: sentPersonaId } : {}),
          signal: controller.signal,
          onItem: (chunk) => {
            accumulatedTextRef.current += chunk;
            dispatch({ type: "item", content: chunk });
            emitAssistant({ type: "delta", text: chunk });
          },
          onDone: () => {
            const accumulated = accumulatedTextRef.current.trim();
            accumulatedTextRef.current = "";
            if (accumulated.length > 0 && targetChatId) {
              store.appendMessage(targetChatId, {
                role: "assistant",
                content: accumulated,
              });
              void bbffChatSync.syncChat(targetChatId);
              refreshChats();
            }
            dispatch({ type: "done" });
            abortControllerRef.current = null;
            emitAssistant({ type: "end" });
          },
          onError: (kind) => {
            handleStreamError(kind, targetChatId, sentPersonaId);
          },
        });
      } catch {
        const uiError = describeBbffError("network");
        dispatch({ type: "error", error: uiError });
        abortControllerRef.current = null;
        emitAssistant({ type: "abort" });
      }
    },
    [emitAssistant, ensureChatId, handleStreamError, options, personaId, refreshChats, state.streaming, store, tokenProvider],
  );

  const retryLast = useCallback(async () => {
    if (state.streaming) {
      return;
    }
    const lastUserMessage = [...state.messages].reverse().find((m) => m.role === "user");
    if (!lastUserMessage) {
      return;
    }

    const config = readSupabaseConfig();
    if (!isSupabaseConfigured(config)) {
      dispatch({
        type: "error",
        error: { text: "Supabase is not configured.", needsSignIn: false },
      });
      return;
    }

    let token: string | null = null;
    try {
      token = await tokenProvider.getToken();
    } catch {
      token = null;
    }

    if (!token) {
      dispatch({
        type: "error",
        error: {
          text: "Your session has ended. Please sign in again.",
          needsSignIn: true,
        },
      });
      return;
    }

    const targetChatId = currentChatId;
    if (!targetChatId) {
      return;
    }

    dispatch({ type: "retry" });

    const controller = new AbortController();
    abortControllerRef.current = controller;
    accumulatedTextRef.current = "";
    const sentPersonaId = personaId;

    try {
      await streamBbffChat({
        endpoint: bbffChatEndpoint(config),
        getToken: () => tokenProvider.getToken(),
        message: lastUserMessage.content,
        sessionId: targetChatId,
        ...(sentPersonaId ? { bbffId: sentPersonaId } : {}),
        signal: controller.signal,
        onItem: (chunk) => {
          accumulatedTextRef.current += chunk;
          dispatch({ type: "item", content: chunk });
        },
        onDone: () => {
          const accumulated = accumulatedTextRef.current.trim();
          accumulatedTextRef.current = "";
          if (accumulated.length > 0 && targetChatId) {
            store.appendMessage(targetChatId, {
              role: "assistant",
              content: accumulated,
            });
            void bbffChatSync.syncChat(targetChatId);
            refreshChats();
          }
          dispatch({ type: "done" });
          abortControllerRef.current = null;
        },
        onError: (kind) => {
          handleStreamError(kind, targetChatId, sentPersonaId);
        },
      });
    } catch {
      const uiError = describeBbffError("network");
      dispatch({ type: "error", error: uiError });
      abortControllerRef.current = null;
    }
  }, [currentChatId, handleStreamError, personaId, refreshChats, state.messages, state.streaming, store, tokenProvider]);

  const selectChat = useCallback((chatId: string) => {
    setInternalChatId(chatId);
    void bbffChatSync.fetchMessages(chatId).then(refreshChats);
  }, [refreshChats]);

  const newChat = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      emitAssistant({ type: "abort" });
    }
    setInternalChatId(null);
    dispatch({ type: "load", messages: [] });
    setPersonaId(store.getLastPersona());
  }, [emitAssistant, store]);

  const deleteChat = useCallback(
    (chatId: string) => {
      store.deleteChat(chatId);
      if (ownerId) bbffChatSync.markDeleted(ownerId, chatId);
      refreshChats();
      if (currentChatId === chatId) {
        newChat();
      }
    },
    [currentChatId, newChat, ownerId, refreshChats, store],
  );

  return {
    messages: state.messages,
    streaming: state.streaming,
    error: state.error,
    chats,
    currentChatId,
    authStatus,
    authNotice,
    personaId,
    selectPersona,
    sendMessage,
    appendVoiceTurn,
    stopStreaming,
    subscribeAssistantText,
    retryLast,
    selectChat,
    newChat,
    deleteChat,
  };
}
