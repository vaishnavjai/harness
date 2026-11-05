/** @jsxImportSource react */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AudioLines, Bell, Calendar, Code, LayoutGrid, MessageSquare, Phone, Plus, Search, Settings } from "lucide-react";
import { BbffSkinScope, ChatBubble, GlassSurface, GradientHeadline, InputPill, PillIconButton, SegmentedToggle } from "./react-app/design-system/bbff";
import "./app/index.css";

function SkinPreview() {
  const [value, setValue] = useState("");
  const [mode, setMode] = useState("chat");
  const nav = [[Plus, "New"], [Search, "Search"], [LayoutGrid, "Apps"], [MessageSquare, "Chat"], [Bell, "Notifications"], [Calendar, "Calendar"], [Phone, "Calls"], [Settings, "Settings"]] as const;
  return <BbffSkinScope className="flex h-screen min-h-0 gap-10 overflow-hidden p-8">
    <GlassSurface as="nav" className="flex h-fit flex-col gap-2 p-2">{nav.map(([icon, label], i) => <PillIconButton key={label} icon={icon} label={label} current={i === 3} />)}</GlassSurface>
    <main className="relative flex min-w-0 flex-1 flex-col items-center justify-center gap-8 px-8 pb-12">
      <GlassSurface className="absolute right-0 top-0 px-5 py-3 text-sm text-[var(--bbff-text-muted)]">Morgan</GlassSurface>
      <GradientHeadline className="text-center">What's on your mind today?</GradientHeadline>
      <section aria-label="Conversation" className="flex w-full max-w-3xl flex-col gap-5">
        <ChatBubble role="user">Can you help me plan my football training this week?</ChatBubble>
        <ChatBubble role="assistant">Absolutely. I can help you build a focused training plan tailored to your goals, schedule, and recent progress. Want me to include on-field drills, gym workouts, or both?</ChatBubble>
      </section>
      <div className="w-full max-w-3xl"><InputPill value={value} onChange={setValue} onSubmit={() => setValue("")} placeholder="Ask me anything..." ariaLabel="Message" sendLabel="Send message" leading={<PillIconButton icon={AudioLines} label="Voice input" />} /></div>
      <SegmentedToggle options={[{ value: "chat", label: "Chat", icon: MessageSquare }, { value: "harness", label: "Harness", icon: Code }]} value={mode} onChange={setMode} ariaLabel="Mode" />
    </main>
  </BbffSkinScope>;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<SkinPreview />);
