/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInRouterContext, useNavigate } from "react-router";
import { Code, Clock3, MessageSquare, Plus, Trash2, ChevronDown, PanelRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BbffSkinScope, ChatBubble, GradientHeadline, GlassSurface, PillIconButton, SegmentedToggle } from "../../design-system/bbff";
import { MarkdownBlock } from "@/components/markdown/markdown";
import { artifactEntries } from "@/app/lib/bbff-artifacts";
import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import { t } from "@/i18n";
import { useBbffPersonas } from "../bbff-personas/use-bbff-personas";
import { BbffVoiceOverlay } from "../bbff-voice/bbff-voice-overlay";
import { useBbffVoice } from "../bbff-voice/use-bbff-voice";
import { BbffArtifactPanel } from "./bbff-artifact-panel";
import { BbffChatComposer } from "./bbff-chat-composer";
import { useBbffChat, type UseBbffChatOptions } from "./use-bbff-chat";

function ChatModeToggle({ disabled }: { disabled: boolean }) {
  const navigate = useNavigate();
  return <SegmentedToggle options={[{ value: "chat", label: t("bbff_chatskin.toggle_chat"), icon: MessageSquare }, { value: "harness", label: t("bbff_chatskin.toggle_harness"), icon: Code }]} value="chat" onChange={(value) => { if (value === "harness") navigate("/session"); }} ariaLabel={t("bbff_chatskin.toggle_label")} disabled={disabled} />;
}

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

  const inRouter = useInRouterContext();
  const chatColumn = (
    <BbffSkinScope className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-black text-white">
      <div className="pointer-events-none absolute right-4 top-4 z-20 flex max-w-[calc(100%-2rem)] flex-wrap items-center justify-end gap-2 sm:right-6 sm:top-6">
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">
          {showPersonas && <GlassSurface className="relative flex h-10 items-center"><select value={personaId ?? ""} onChange={(e) => selectPersona(e.target.value || null)} disabled={streaming} className="h-full max-w-[180px] appearance-none truncate bg-transparent py-2 pl-3 pr-8 text-sm text-white outline-none" aria-label="Choose a persona" data-testid="bbff-persona-picker"><option value="">No persona</option>{personaId && !selectedPersona && <option value={personaId}>{personas.status === "loading" ? "Loading..." : "Unavailable BBFF"}</option>}{personas.personas.map((p) => <option key={p.id} value={p.id}>{`${p.emoji} ${p.name}`}</option>)}</select><ChevronDown className="pointer-events-none absolute right-3" size={14} aria-hidden="true" /></GlassSurface>}
          {chats.length > 0 && <GlassSurface className="flex h-10 items-center gap-1 pl-3"><Clock3 size={16} aria-hidden="true" /><select value={currentChatId ?? ""} onChange={(e) => e.target.value ? handleSelectChat(e.target.value) : handleNewChat()} className="h-full max-w-[180px] appearance-none bg-transparent px-2 text-sm text-white outline-none" aria-label="Select past chat"><option value="">Current / New</option>{chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</select>{currentChatId && <PillIconButton icon={Trash2} label="Delete this chat" onClick={() => handleDeleteChat(currentChatId)} />}</GlassSurface>}
          {artifacts.length > 0 && <Button type="button" variant="outline" aria-pressed={panelOpen} onClick={() => setPanelOpen((open) => !open)} data-testid="bbff-artifacts-toggle" className="h-10 rounded-full border-[var(--bbff-border)] bg-[var(--bbff-surface)] text-sm text-white"><PanelRight size={16} className="mr-2" />{t("bbff_feature.artifacts.toggle", { n: artifacts.length })}</Button>}
          <PillIconButton icon={Plus} label="New chat" onClick={handleNewChat} data-testid="bbff-new-chat" className="size-10 border-[var(--bbff-border)] bg-[var(--bbff-surface)]" />
        </div>
      </div>
      <div ref={scrollRef} onScroll={handleScroll} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 pt-16 sm:px-8 sm:pt-20">
        {messages.length <= 2 && <div className="mx-auto flex min-h-[22vh] w-full max-w-4xl flex-col items-center justify-end pb-5" data-testid="bbff-empty-state">{messages.length === 0 && <div className="min-h-[clamp(100px,24vh,240px)] w-full" data-testid="bbff-avatar-slot" />}<GradientHeadline className="text-center text-[clamp(2rem,5vw,4.5rem)]">{t("bbff_chatskin.headline")}</GradientHeadline>{authNotice !== null && <p className="mt-2 text-sm text-white/60" data-testid="bbff-auth-notice">{authNotice}</p>}</div>}
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 py-4">
          {messages.length === 0 && greeting && <div data-testid="bbff-persona-greeting"><ChatBubble role="assistant" className="max-w-[85%]">{greeting}</ChatBubble></div>}
          {messages.map((msg, idx) => { const isAssistant = msg.role === "assistant"; const isLast = idx === messages.length - 1; return <div key={msg.id} className={`justify-start flex w-full flex-col gap-2 ${isAssistant ? "items-start" : "items-end"}`}><ChatBubble role={isAssistant ? "assistant" : "user"} className="max-w-[85%]">{isAssistant ? <MarkdownBlock text={msg.content} streaming={streaming && isLast} className="text-base" /> : msg.content}</ChatBubble>{isAssistant && artifactIds.has(msg.id) && <Button type="button" variant="outline" size="xs" onClick={() => { setPanelActiveId(msg.id); setPanelOpen(true); }} data-testid="bbff-artifact-open">{t("bbff_feature.artifacts.open")}</Button>}</div>; })}
        </div>
      </div>
      {error && <div className="px-4 pb-2"><div data-testid="bbff-error-line"><GlassSurface className="mx-auto flex max-w-4xl items-center justify-between rounded-2xl border-red-400/30 bg-red-950/60 px-4 py-2 text-sm text-red-200"><span>{error.text}</span>{lastUserMessage && <Button type="button" variant="outline" size="xs" onClick={retryLast} className="ml-3 shrink-0">Try again</Button>}</GlassSurface></div></div>}
      <div className="shrink-0 px-4 pb-3 pt-2 sm:px-6"><div className="mx-auto w-full max-w-4xl">{messages.length > 2 && authNotice !== null && <p className="mb-2 text-center text-sm text-white/60" data-testid="bbff-auth-notice">{authNotice}</p>}<BbffChatComposer onSend={sendMessage} onStop={stopStreaming} streaming={streaming} disabled={authStatus !== "signed_in"} onVoice={voiceAllowed ? () => void voice.enterVoice() : undefined} /><div className="mt-2 flex justify-center">{inRouter ? <ChatModeToggle disabled={streaming} /> : <div role="radiogroup" aria-label={t("bbff_chatskin.toggle_label")}><button type="button" role="radio" aria-checked="true" disabled={streaming}>{t("bbff_chatskin.toggle_chat")}</button><button type="button" role="radio" aria-checked="false" disabled={streaming}>{t("bbff_chatskin.toggle_harness")}</button></div>}</div></div></div>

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
    </BbffSkinScope>
  );

  return (
    <div className="flex h-full w-full bg-black" data-testid="bbff-chat-page">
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
