/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInRouterContext, useNavigate } from "react-router";
import { AnimatePresence, motion } from "motion/react";
import { MessageSquare, Plus, Trash2, ChevronDown, PanelRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BbffSkinScope, ChatBubble, GradientHeadline, GlassSurface, PillIconButton, StreamingDots, BBFF_AVATAR_SLOT, BBFF_BOTTOM_DOCK, BBFF_CONTENT_COLUMN, BBFF_HEADLINE, enterProps, exitProps, useBbffReducedMotion } from "../../design-system/bbff";
import { BbffModeToggle } from "../bbff-shared/bbff-mode-toggle";
import { BbffHistoryMenu } from "../bbff-shared/bbff-history-menu";
import { BbffTopCluster } from "../bbff-shared/bbff-top-cluster";
import { MarkdownBlock } from "@/components/markdown/markdown";
import { artifactEntries } from "@/app/lib/bbff-artifacts";
import { isBbffManagedBuild } from "@/app/lib/bbff-mode";
import { t } from "@/i18n";
import { useBbffPersonas } from "../bbff-personas/use-bbff-personas";
import { BbffVoiceOverlay } from "../bbff-voice/bbff-voice-overlay";
import { useBbffVoice } from "../bbff-voice/use-bbff-voice";
import { useChatVoiceTarget } from "../bbff-voice/voice-targets";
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
    appendVoiceTurn,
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
  const voiceTarget = useChatVoiceTarget({ sendMessage, appendVoiceTurn, stopStreaming, subscribeAssistantText, streaming, authStatus });
  const voice = useBbffVoice({
    target: voiceTarget,
    mode: "chat",
    init: () => ({
      personaName: selectedPersona?.name,
      personaInstructions: selectedPersona?.instructions,
      firstLine: greeting,
      context: messages.map((message) => ({ role: message.role, text: message.content })),
    }),
    errorText: error?.text ?? null,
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
  const reduced = useBbffReducedMotion();
  const headlineEnter = enterProps({ y: 12, blur: 8, duration: "hero", ease: "decelerate" }, reduced);
  const dockEnter = enterProps({ y: 16, duration: "slow", delay: 0.12 }, reduced);
  const userEnter = enterProps({ y: 10, scale: 0.98, spring: "ui" }, reduced);
  const assistantEnter = enterProps({ y: 8, duration: "base", ease: "standard" }, reduced);
  const chatColumn = (
    <BbffSkinScope className="relative flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-black text-white">
      <BbffTopCluster>
          {showPersonas && <GlassSurface className="relative flex h-10 items-center"><select value={personaId ?? ""} onChange={(e) => selectPersona(e.target.value || null)} disabled={streaming} className="h-full max-w-[180px] appearance-none truncate bg-transparent py-2 pl-3 pr-8 text-sm text-white outline-none" aria-label="Choose a persona" data-testid="bbff-persona-picker"><option value="">No persona</option>{personaId && !selectedPersona && <option value={personaId}>{personas.status === "loading" ? "Loading..." : "Unavailable BBFF"}</option>}{personas.personas.map((p) => <option key={p.id} value={p.id}>{`${p.emoji} ${p.name}`}</option>)}</select><ChevronDown className="pointer-events-none absolute right-3" size={14} aria-hidden="true" /></GlassSurface>}
          {chats.length > 0 && <BbffHistoryMenu ariaLabel={t("bbff_shell.chat_history_aria")} testId="bbff-chat-history" triggerLabel={chats.find((chat) => chat.id === currentChatId)?.title ?? t("bbff_shell.new_chat")} selectedId={currentChatId} sections={[{ id: "recent", label: t("bbff_shell.section_recent"), items: chats.map((chat) => ({ id: chat.id, title: chat.title, actions: [{ id: "delete", label: t("bbff_shell.delete_chat"), icon: Trash2, destructive: true, onSelect: () => handleDeleteChat(chat.id) }] })) }]} newLabel={t("bbff_shell.new_chat")} onNew={handleNewChat} onSelect={handleSelectChat} actionsLabel={t("bbff_shell.row_actions")} />}
          {artifacts.length > 0 && <Button type="button" variant="outline" aria-pressed={panelOpen} onClick={() => setPanelOpen((open) => !open)} data-testid="bbff-artifacts-toggle" className="h-10 rounded-full border-[var(--bbff-border)] bg-[var(--bbff-surface)] text-sm text-white"><PanelRight size={16} className="mr-2" />{t("bbff_feature.artifacts.toggle", { n: artifacts.length })}</Button>}
          <PillIconButton icon={Plus} label="New chat" onClick={handleNewChat} data-testid="bbff-new-chat" className="size-10 border-[var(--bbff-border)] bg-[var(--bbff-surface)]" />
      </BbffTopCluster>
      <div ref={scrollRef} onScroll={handleScroll} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 pt-16 sm:px-8 sm:pt-20">
        <AnimatePresence mode="popLayout">{messages.length <= 2 && <motion.div key="empty" animate={{ opacity: 1 }} exit={exitProps("base", reduced)} className="mx-auto flex min-h-[22vh] w-full max-w-4xl flex-col items-center justify-end pb-5" data-testid="bbff-empty-state">{messages.length === 0 && <div className={BBFF_AVATAR_SLOT} data-testid="bbff-avatar-slot" />}<motion.div {...headlineEnter}><GradientHeadline className={BBFF_HEADLINE}>{t("bbff_chatskin.headline")}</GradientHeadline></motion.div>{authNotice !== null && <p className="mt-2 text-sm text-white/60" data-testid="bbff-auth-notice">{authNotice}</p>}</motion.div>}</AnimatePresence>
        <motion.div layout="position" className={`${BBFF_CONTENT_COLUMN} flex flex-col gap-4 py-4`}>
          {messages.length === 0 && greeting && <div data-testid="bbff-persona-greeting"><ChatBubble role="assistant" className="max-w-[85%]">{greeting}</ChatBubble></div>}
          {messages.map((msg, idx) => { const isAssistant = msg.role === "assistant"; const isLast = idx === messages.length - 1; const enter = isAssistant ? assistantEnter : userEnter; const waiting = isAssistant && isLast && streaming && msg.content === ""; return <motion.div key={msg.id} layout="position" {...enter} initial={idx >= messages.length - 2 ? enter.initial : false} className={`justify-start flex w-full flex-col gap-2 ${isAssistant ? "items-start" : "items-end"}`}><ChatBubble role={isAssistant ? "assistant" : "user"} className="max-w-[85%]">{waiting ? <StreamingDots label="Assistant is replying" /> : isAssistant ? <MarkdownBlock text={msg.content} streaming={streaming && isLast} className="text-base" /> : msg.content}</ChatBubble>{isAssistant && artifactIds.has(msg.id) && <Button type="button" variant="outline" size="xs" onClick={() => { setPanelActiveId(msg.id); setPanelOpen(true); }} data-testid="bbff-artifact-open">{t("bbff_feature.artifacts.open")}</Button>}</motion.div>; })}
        </motion.div>
      </div>
      {error && <div className="px-4 pb-2"><div data-testid="bbff-error-line"><GlassSurface className="mx-auto flex max-w-4xl items-center justify-between rounded-2xl border-red-400/30 bg-red-950/60 px-4 py-2 text-sm text-red-200"><span>{error.text}</span>{lastUserMessage && <Button type="button" variant="outline" size="xs" onClick={retryLast} className="ml-3 shrink-0">Try again</Button>}</GlassSurface></div></div>}
      <div className={BBFF_BOTTOM_DOCK}><div className={BBFF_CONTENT_COLUMN}>{messages.length > 2 && authNotice !== null && <p className="mb-2 text-center text-sm text-white/60" data-testid="bbff-auth-notice">{authNotice}</p>}<motion.div {...dockEnter}><BbffChatComposer onSend={sendMessage} onStop={stopStreaming} streaming={streaming} disabled={authStatus !== "signed_in"} onVoice={voiceAllowed ? () => void voice.enterVoice() : undefined} /></motion.div><div className="mt-2 flex justify-center">{inRouter ? <BbffModeToggle mode="chat" disabled={streaming} /> : <div role="radiogroup" aria-label={t("bbff_chatskin.toggle_label")}><button type="button" role="radio" aria-checked="true" disabled={streaming}>{t("bbff_chatskin.toggle_chat")}</button><button type="button" role="radio" aria-checked="false" disabled={streaming}>{t("bbff_chatskin.toggle_harness")}</button></div>}</div></div></div>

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
