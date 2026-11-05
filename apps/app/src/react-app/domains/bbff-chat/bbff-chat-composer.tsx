/** @jsxImportSource react */
import { useCallback, useState } from "react";
import { AudioLines } from "lucide-react";
import { t } from "@/i18n";
import { InputPill, PillIconButton } from "../../design-system/bbff";

export type BbffChatComposerProps = {
  onSend: (text: string) => void;
  onStop?: () => void;
  streaming?: boolean;
  disabled?: boolean;
  /** Starts a voice session. The microphone button shows only when this is given. */
  onVoice?: () => void;
  placeholder?: string;
  className?: string;
};

const MAX_CHARACTERS = 8000;

export function BbffChatComposer({ onSend, onStop, streaming = false, disabled = false, onVoice, placeholder = t("bbff_chatskin.placeholder"), className }: BbffChatComposerProps) {
  const [text, setText] = useState("");
  const isOverLimit = text.length > MAX_CHARACTERS;
  const canSend = !disabled && !streaming && !isOverLimit && text.trim().length > 0;
  const handleSend = useCallback(() => { if (!canSend) return; const toSend = text; setText(""); onSend(toSend); }, [canSend, onSend, text]);

  return <div className={`flex w-full flex-col gap-1.5 ${className ?? ""}`}>
    <InputPill value={text} onChange={setText} onSubmit={handleSend} placeholder={disabled ? "Please sign in to send messages" : placeholder} disabled={disabled || streaming} sendDisabled={isOverLimit} leading={onVoice ? <PillIconButton icon={AudioLines} label={t("bbff_voice.start")} data-testid="bbff-voice-mic" onClick={onVoice} disabled={disabled || streaming} /> : undefined} sendLabel="Send message" sendTestId="bbff-chat-send" ariaLabel="Message" testId="bbff-chat-input" busy={streaming} onStop={onStop} stopLabel="Stop generating" />
    {isOverLimit && <div className="flex items-center justify-between rounded-xl border border-red-400/20 bg-red-500/10 px-3 py-2 text-xs text-red-200"><span>Message is too long. The server limit is {MAX_CHARACTERS} characters.</span><span>{text.length} / {MAX_CHARACTERS}</span></div>}
  </div>;
}
