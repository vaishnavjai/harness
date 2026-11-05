/** @jsxImportSource react */
import type { ReactNode } from "react";
export function ChatBubble({ role, className = "", children }: { role: "user" | "assistant"; className?: string; children?: ReactNode }) {
  return <div data-bbff-tail={role === "user" ? "" : undefined} className={`relative w-fit max-w-[85%] border border-[var(--bbff-border)] ${role === "user" ? "ml-auto whitespace-pre-wrap rounded-[22px] rounded-br-[8px] bg-[var(--bbff-surface-strong)] after:absolute after:bottom-[-1px] after:right-[-5px] after:size-3 after:rotate-45 after:border-b after:border-r after:border-[var(--bbff-border)] after:bg-[#0b0b0b]" : "mr-auto rounded-[28px] bg-[var(--bbff-surface)]"} px-5 py-4 text-base font-normal text-[var(--bbff-text)] ${className}`}>{children}</div>;
}
