/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  createBbffChatStore,
  type BbffChatSummary,
  type BbffMessage,
} from "@/app/lib/bbff-chat-store";
import {
  bbffChatEndpoint,
  describeBbffError,
  getSharedAccessTokenProvider,
  type AccessTokenProvider,
  type BbffUiError,
} from "@/app/lib/bbff-session";
import { streamBbffChat } from "@/app/lib/bbff-stream-client";
import { isSupabaseConfigured, readSupabaseConfig } from "@/app/lib/supabase-config";
import {
  bbffChatReducer,
  createInitialBbffChatState,
  type BbffChatState,
} from "./bbff-chat-state";

export type UseBbffChatOptions = {
  chatId?: string | null;
  onChatCreated?: (chatId: string) => void;
  store?: ReturnType<typeof createBbffChatStore>;
  tokenProvider?: AccessTokenProvider;
};

export type BbffAuthStatus = "loading" | "signed_in" | "not_signed_in" | "not_configured";

export type UseBbffChatResult = {
  messages: BbffMessage[];
  streaming: boolean;
  error: BbffUiError | null;
  chats: BbffChatSummary[];
  currentChatId: string | null;
  authStatus: BbffAuthStatus;
  authNotice: string | null;
  sendMessage: (text: string) => Promise<void>;
  stopStreaming: () => void;
  retryLast: () => Promise<void>;
  selectChat: (chatId: string) => void;
  newChat: () => void;
  deleteChat: (chatId: string) => void;
};

export function useBbffChat(options?: UseBbffChatOptions): UseBbffChatResult {
  const store = useMemo(() => options?.store ?? createBbffChatStore(), [options?.store]);
  const tokenProvider = useMemo(
    () => options?.tokenProvider ?? getSharedAccessTokenProvider(),
    [options?.tokenProvider],
  );

  const [internalChatId, setInternalChatId] = useState<string | null>(options?.chatId ?? null);
  const currentChatId = options?.chatId !== undefined ? options.chatId : internalChatId;

  const [chats, setChats] = useState<BbffChatSummary[]>(() => store.listChats());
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

  const abortControllerRef = useRef<AbortController | null>(null);
  const accumulatedTextRef = useRef<string>("");
  const selfCreatedChatIdRef = useRef<string | null>(null);
  const activeChatIdRef = useRef<string | null>(currentChatId);
  activeChatIdRef.current = currentChatId;

  const refreshChats = useCallback(() => {
    setChats(store.listChats());
  }, [store]);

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
        if (!cancelled) {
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
    }
    if (currentChatId) {
      const loaded = store.getChat(currentChatId);
      dispatch({ type: "load", messages: loaded ? loaded.messages : [] });
    } else {
      dispatch({ type: "load", messages: [] });
    }
  }, [currentChatId, store]);

  const stopStreaming = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const accumulated = accumulatedTextRef.current.trim();
    const targetChatId = activeChatIdRef.current;
    if (accumulated.length > 0 && targetChatId) {
      store.appendMessage(targetChatId, {
        role: "assistant",
        content: accumulated,
      });
      refreshChats();
    }
    dispatch({ type: "stop" });
  }, [refreshChats, store]);

  const sendMessage = useCallback(
    async (text: string) => {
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

      let targetChatId = currentChatId;
      if (!targetChatId) {
        const newChat = store.createChat();
        targetChatId = newChat.id;
        selfCreatedChatIdRef.current = targetChatId;
        setInternalChatId(targetChatId);
        activeChatIdRef.current = targetChatId;
        options?.onChatCreated?.(targetChatId);
      }

      // Persist user message at once
      store.appendMessage(targetChatId, {
        role: "user",
        content: trimmed,
      });
      refreshChats();

      dispatch({ type: "send", userMessage: trimmed });

      const controller = new AbortController();
      abortControllerRef.current = controller;
      accumulatedTextRef.current = "";

      try {
        await streamBbffChat({
          endpoint: bbffChatEndpoint(config),
          getToken: () => tokenProvider.getToken(),
          message: trimmed,
          sessionId: targetChatId,
          signal: controller.signal,
          onItem: (chunk) => {
            accumulatedTextRef.current += chunk;
            dispatch({ type: "item", content: chunk });
          },
          onDone: () => {
            const accumulated = accumulatedTextRef.current.trim();
            if (accumulated.length > 0 && targetChatId) {
              store.appendMessage(targetChatId, {
                role: "assistant",
                content: accumulated,
              });
              refreshChats();
            }
            dispatch({ type: "done" });
            abortControllerRef.current = null;
          },
          onError: (kind) => {
            const uiError = describeBbffError(kind);
            dispatch({ type: "error", error: uiError });
            abortControllerRef.current = null;
          },
        });
      } catch {
        const uiError = describeBbffError("network");
        dispatch({ type: "error", error: uiError });
        abortControllerRef.current = null;
      }
    },
    [currentChatId, options, refreshChats, state.streaming, store, tokenProvider],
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

    try {
      await streamBbffChat({
        endpoint: bbffChatEndpoint(config),
        getToken: () => tokenProvider.getToken(),
        message: lastUserMessage.content,
        sessionId: targetChatId,
        signal: controller.signal,
        onItem: (chunk) => {
          accumulatedTextRef.current += chunk;
          dispatch({ type: "item", content: chunk });
        },
        onDone: () => {
          const accumulated = accumulatedTextRef.current.trim();
          if (accumulated.length > 0 && targetChatId) {
            store.appendMessage(targetChatId, {
              role: "assistant",
              content: accumulated,
            });
            refreshChats();
          }
          dispatch({ type: "done" });
          abortControllerRef.current = null;
        },
        onError: (kind) => {
          const uiError = describeBbffError(kind);
          dispatch({ type: "error", error: uiError });
          abortControllerRef.current = null;
        },
      });
    } catch {
      const uiError = describeBbffError("network");
      dispatch({ type: "error", error: uiError });
      abortControllerRef.current = null;
    }
  }, [currentChatId, refreshChats, state.messages, state.streaming, store, tokenProvider]);

  const selectChat = useCallback((chatId: string) => {
    setInternalChatId(chatId);
  }, []);

  const newChat = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setInternalChatId(null);
    dispatch({ type: "load", messages: [] });
  }, []);

  const deleteChat = useCallback(
    (chatId: string) => {
      store.deleteChat(chatId);
      refreshChats();
      if (currentChatId === chatId) {
        newChat();
      }
    },
    [currentChatId, newChat, refreshChats, store],
  );

  return {
    messages: state.messages,
    streaming: state.streaming,
    error: state.error,
    chats,
    currentChatId,
    authStatus,
    authNotice,
    sendMessage,
    stopStreaming,
    retryLast,
    selectChat,
    newChat,
    deleteChat,
  };
}
