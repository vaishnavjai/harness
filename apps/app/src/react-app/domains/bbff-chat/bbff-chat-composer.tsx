/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Mic, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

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

export function BbffChatComposer({
  onSend,
  onStop,
  streaming = false,
  disabled = false,
  onVoice,
  placeholder = "Send a message...",
  className,
}: BbffChatComposerProps) {
  const [text, setText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isOverLimit = text.length > MAX_CHARACTERS;
  const canSend = !disabled && !streaming && !isOverLimit && text.trim().length > 0;

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    }
  }, []);

  useEffect(() => {
    adjustHeight();
  }, [text, adjustHeight]);

  const handleSend = useCallback(() => {
    if (!canSend) return;
    const toSend = text;
    setText("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    onSend(toSend);
  }, [canSend, onSend, text]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className={cn("flex flex-col gap-1.5 w-full", className)}>
      <div className="relative flex items-end gap-2 rounded-2xl border border-input bg-background/80 p-2 shadow-xs transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={disabled || streaming}
          placeholder={disabled ? "Please sign in to send messages" : placeholder}
          rows={1}
          className="flex-1 max-h-60 resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
        />
        {onVoice && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onVoice}
            disabled={disabled || streaming}
            className="shrink-0 rounded-xl"
            title={t("bbff_voice.start")}
            aria-label={t("bbff_voice.start")}
            data-testid="bbff-voice-mic"
          >
            <Mic className="h-4 w-4" />
          </Button>
        )}
        {streaming ? (
          <Button
            type="button"
            variant="secondary"
            size="icon-sm"
            onClick={onStop}
            className="shrink-0 rounded-xl"
            title="Stop generating"
            aria-label="Stop generating"
          >
            <Square className="h-4 w-4 fill-current text-foreground" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="default"
            size="icon-sm"
            onClick={handleSend}
            disabled={!canSend}
            className="shrink-0 rounded-xl"
            title="Send message"
            aria-label="Send message"
          >
            <ArrowUp className="h-4 w-4" />
          </Button>
        )}
      </div>

      {isOverLimit && (
        <div className="flex items-center justify-between px-2 text-xs text-destructive">
          <span>Message is too long. The server limit is {MAX_CHARACTERS} characters.</span>
          <span>
            {text.length} / {MAX_CHARACTERS}
          </span>
        </div>
      )}
    </div>
  );
}
