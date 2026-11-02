/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Message,
  MessageAvatar,
  MessageContent,
} from "@/components/ui/message";
import { artifactEntries } from "@/app/lib/bbff-artifacts";
import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import { t } from "@/i18n";
import { useBbffPersonas } from "../bbff-personas/use-bbff-personas";
import { BbffVoiceOverlay } from "../bbff-voice/bbff-voice-overlay";
import { useBbffVoice } from "../bbff-voice/use-bbff-voice";
import { BbffArtifactPanel } from "./bbff-artifact-panel";
import { BbffChatComposer } from "./bbff-chat-composer";
import { useBbffChat, type UseBbffChatOptions } from "./use-bbff-chat";

export type BbffChatPageProps = {
  chatId?: string;
  chatOptions?: UseBbffChatOptions;
  onNavigateChat?: (chatId: string | null) => void;
};

export function BbffChatPage({
  chatId,
  chatOptions,
  onNavigateChat,
}: BbffChatPageProps) {
  const personas = useBbffPersonas({ tokenProvider: chatOptions?.tokenProvider });
  const {
    messages,
    streaming,
    error,
    chats,
    currentChatId,
    authStatus,
    authNotice,
    personaId,
    selectPersona,
    sendMessage,
    stopStreaming,
    subscribeAssistantText,
    retryLast,
    selectChat,
    newChat,
    deleteChat,
  } = useBbffChat({
    chatId,
    ...chatOptions,
    onChatCreated: (newId) => {
      chatOptions?.onChatCreated?.(newId);
      onNavigateChat?.(newId);
    },
    onPersonaMissing: () => {
      chatOptions?.onPersonaMissing?.();
      personas.reload();
    },
  });

  const showPersonas = isBbffManagedBuild();
  const selectedPersona = personas.personas.find((p) => p.id === personaId) ?? null;
  const greeting = showPersonas ? selectedPersona?.greeting.trim() ?? "" : "";

  // Voice is a BBFF feature; a persona with voice turned off hides it (no persona, or one still loading, keeps it).
  const voiceAllowed = showPersonas && selectedPersona?.voice_enabled !== false;
  const voice = useBbffVoice({
    chat: { sendMessage, stopStreaming, subscribeAssistantText, streaming, authStatus },
    chatErrorText: error?.text ?? null,
    speakEnabled: voiceAllowed,
    tokenProvider: chatOptions?.tokenProvider,
  });

  // Artifacts: code, tables and long answers of finished assistant messages. The panel never opens by
  // itself (on a desktop window it would cover the chat) and starts closed again in every chat.
  const showArtifacts = isBbffManagedBuild();
  const artifacts = useMemo(
    // ponytail: rescans every finished message per streamed token; cache per message if histories get huge
    () => (showArtifacts ? artifactEntries(messages, streaming) : []),
    [messages, showArtifacts, streaming],
  );
  const artifactIds = useMemo(() => new Set(artifacts.map((entry) => entry.id)), [artifacts]);
  const [panelChatId, setPanelChatId] = useState(currentChatId);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelActiveId, setPanelActiveId] = useState<string | null>(null);
  if (panelChatId !== currentChatId) {
    setPanelChatId(currentChatId);
    setPanelOpen(false);
    setPanelActiveId(null);
  }

  const scrollRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef(true);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const threshold = 50;
    isAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
  };

  useEffect(() => {
    if (streaming && isAtBottomRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [streaming, messages]);

  // When user messages change, scroll to bottom
  useEffect(() => {
    if (messages.length > 0 && isAtBottomRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length]);

  const handleSelectChat = (id: string) => {
    selectChat(id);
    onNavigateChat?.(id);
  };

  const handleNewChat = () => {
    newChat();
    onNavigateChat?.(null);
  };

  const handleDeleteChat = (id: string) => {
    if (typeof window !== "undefined" && window.confirm) {
      const ok = window.confirm("Are you sure you want to delete this chat?");
      if (!ok) return;
    }
    deleteChat(id);
    if (currentChatId === id) {
      onNavigateChat?.(null);
    }
  };

  const lastUserMessage = [...messages].reverse().find((m) => m.role === "user");

  const chatColumn = (
    <div className="relative flex h-full min-w-0 flex-1 flex-col bg-background text-foreground">
      {/* Header bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border/50 px-4">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-5 w-5 text-muted-foreground" />
          <h1 className="text-base font-semibold">BBFF Chat</h1>
        </div>

        <div className="flex items-center gap-2">
          {artifacts.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={panelOpen}
              onClick={() => setPanelOpen((open) => !open)}
              className="rounded-xl text-xs"
              data-testid="bbff-artifacts-toggle"
            >
              {t("bbff_feature.artifacts.toggle", { n: artifacts.length })}
            </Button>
          )}

          {showPersonas && (
            <select
              value={personaId ?? ""}
              onChange={(e) => selectPersona(e.target.value || null)}
              disabled={streaming}
              className="h-8 max-w-[180px] truncate rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring"
              aria-label="Choose a persona"
              data-testid="bbff-persona-picker"
            >
              <option value="">No persona</option>
              {personaId && !selectedPersona && (
                <option value={personaId}>{personas.status === "loading" ? "Loading..." : "Unavailable BBFF"}</option>
              )}
              {personas.personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {`${p.emoji} ${p.name}`}
                </option>
              ))}
            </select>
          )}

          {chats.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                value={currentChatId ?? ""}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val) {
                    handleSelectChat(val);
                  } else {
                    handleNewChat();
                  }
                }}
                className="h-8 max-w-[200px] truncate rounded-lg border border-input bg-background px-2 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring"
                aria-label="Select past chat"
              >
                <option value="">Current / New</option>
                {chats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>

              {currentChatId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => handleDeleteChat(currentChatId)}
                  title="Delete this chat"
                  aria-label="Delete this chat"
                >
                  <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                </Button>
              )}
            </div>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleNewChat}
            className="gap-1 rounded-xl text-xs"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New chat</span>
          </Button>
        </div>
      </header>

      {/* Messages scrolling container */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-6"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {messages.length === 0 && greeting ? (
            // Display only: the greeting is never stored and never sent to the model.
            <Message className="justify-start gap-3" data-testid="bbff-persona-greeting">
              <MessageAvatar
                src=""
                alt={selectedPersona?.name ?? "Assistant"}
                fallback={selectedPersona?.emoji ?? "AI"}
                className="bg-muted text-xs text-muted-foreground"
              />
              <MessageContent className="max-w-[85%] rounded-2xl bg-muted/40 px-3.5 py-2.5 text-sm">
                {greeting}
              </MessageContent>
            </Message>
          ) : messages.length === 0 ? (
            <div
              className="flex min-h-[300px] flex-col items-center justify-center p-8 text-center"
              data-testid="bbff-empty-state"
            >
              <div className="mb-4 rounded-full bg-muted/50 p-4">
                <MessageSquare className="h-8 w-8 text-muted-foreground/60" />
              </div>
              <h2 className="text-lg font-medium text-foreground">BBFF Chat</h2>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                {authNotice ?? "Start a conversation with the assistant."}
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isAssistant = msg.role === "assistant";
              const isLast = idx === messages.length - 1;

              if (isAssistant) {
                return (
                  <Message key={msg.id} className="flex-wrap justify-start gap-x-3 gap-y-1">
                    <MessageAvatar
                      src=""
                      alt="Assistant"
                      fallback="AI"
                      className="bg-muted text-xs text-muted-foreground"
                    />
                    <MessageContent
                      markdown
                      isStreaming={streaming && isLast}
                      className="max-w-[85%] rounded-2xl bg-muted/40 px-3.5 py-2.5 text-sm"
                    >
                      {msg.content}
                    </MessageContent>
                    {artifactIds.has(msg.id) && (
                      <div className="w-full pl-11">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setPanelActiveId(msg.id);
                            setPanelOpen(true);
                          }}
                          data-testid="bbff-artifact-open"
                        >
                          {t("bbff_feature.artifacts.open")}
                        </Button>
                      </div>
                    )}
                  </Message>
                );
              }

              return (
                <Message key={msg.id} className="justify-end">
                  <MessageContent className="max-w-[80%] rounded-2xl bg-primary px-3.5 py-2.5 text-sm text-primary-foreground">
                    {msg.content}
                  </MessageContent>
                </Message>
              );
            })
          )}
        </div>
      </div>

      {/* Error notification line */}
      {error && (
        <div className="px-4 pb-2">
          <div
            className="mx-auto flex max-w-3xl items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
            data-testid="bbff-error-line"
          >
            <span>{error.text}</span>
            {lastUserMessage && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={retryLast}
                className="ml-3 shrink-0"
              >
                Try again
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Bottom Composer */}
      <div className="border-t border-border/50 bg-background/80 p-4">
        <div className="mx-auto max-w-3xl">
          <BbffChatComposer
            onSend={sendMessage}
            onStop={stopStreaming}
            streaming={streaming}
            disabled={authStatus !== "signed_in"}
            onVoice={voiceAllowed ? () => void voice.enterVoice() : undefined}
          />
        </div>
      </div>

      {voiceAllowed && voice.active && (
        <BbffVoiceOverlay
          mode={voice.mode}
          userSpeaking={voice.userSpeaking}
          interimText={voice.interimText}
          analyser={voice.analyser}
          notice={voice.notice}
          avatarText={selectedPersona?.emoji ?? null}
          onExit={voice.exitVoice}
          onRetry={voice.canRetry ? () => void voice.enterVoice() : undefined}
        />
      )}
    </div>
  );

  return (
    <div className="flex h-full w-full" data-testid="bbff-chat-page">
      {chatColumn}
      {panelOpen && artifacts.length > 0 && (
        <BbffArtifactPanel
          entries={artifacts}
          activeId={panelActiveId}
          onSelect={setPanelActiveId}
          onClose={() => setPanelOpen(false)}
        />
      )}
    </div>
  );
}
