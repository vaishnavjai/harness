/** @jsxImportSource react */
import { Code, MessageSquare } from "lucide-react";
import { useNavigate } from "react-router";
import { t } from "@/i18n";
import { SegmentedToggle } from "@/react-app/design-system/bbff";

export function BbffModeToggle({ mode, disabled = false }: { mode: "chat" | "harness"; disabled?: boolean }) {
  const navigate = useNavigate();
  return <SegmentedToggle options={[{ value: "chat", label: t("bbff_chatskin.toggle_chat"), icon: MessageSquare }, { value: "harness", label: t("bbff_chatskin.toggle_harness"), icon: Code }]} value={mode} onChange={(value) => { if (value !== mode) navigate(value === "chat" ? "/bbff" : "/session"); }} ariaLabel={t("bbff_chatskin.toggle_label")} disabled={disabled} />;
}
