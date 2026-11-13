import { createClient, unwrap } from "@/app/lib/opencode";
import { composeNativeSessionSnapshot } from "@/app/lib/opencode-session-native";
import { useComposerStateStore } from "../session/surface/composer-state-store";
import { useSessionActivityStore } from "../session/status/session-activity-store";
import { setQueuedSendContext, type QueuedSendContext } from "../session/sync/queued-send-context";
import { ensureWorkspaceSessionSync } from "../session/sync/session-sync";
import { snapshotToUIMessages } from "../session/sync/usechat-adapter";
import type { VoiceTaskEngine } from "./harness-voice-tasks";
import { harnessTurnResult } from "./voice-targets";

// Send context of every session a voice task uses, kept for follow-ups after the user switches workspace.
// ponytail: grows by one small entry per voice task for the life of the window.
const contexts = new Map<string, QueuedSendContext>();

export type VoiceEngineInput = {
  /** Context of the selected workspace; null when there is none. */
  context: QueuedSendContext | null;
  /** The session on screen, if any. */
  focused: { id: string; title: string } | null;
  /** Refetches the sidebar's session list of the selected workspace. */
  reloadSessions: () => void;
};

/** The voice task engine on the real app: new sessions via the engine client, sends via the global queue drainer. */
export function createVoiceTaskEngine({ context, focused, reloadSessions }: VoiceEngineInput): VoiceTaskEngine {
  const contextOf = (sessionId: string) => {
    const stored = contexts.get(sessionId);
    if (!stored) throw new Error("unknown voice session");
    // The current context carries the freshest token for the same workspace.
    return context?.workspaceId === stored.workspaceId ? context : stored;
  };
  return {
    canRun: () => context !== null,
    async createSession() {
      if (!context) throw new Error("no workspace");
      const client = createClient(context.opencodeBaseUrl, context.workspaceRoot || undefined, { token: context.harnessToken, mode: "harness" });
      const session = unwrap(await client.session.create({ directory: context.workspaceRoot || undefined }));
      contexts.set(session.id, context);
      return { id: session.id, workspaceId: context.workspaceId };
    },
    enqueue(sessionId, text) {
      setQueuedSendContext(sessionId, contextOf(sessionId));
      useComposerStateStore.getState().appendQueuedDraft(sessionId, {
        mode: "prompt",
        parts: [{ type: "text", text }],
        attachments: [],
        text,
        resolvedText: text,
      });
    },
    watch(sessionId, onStatus, onWaiting) {
      const { workspaceId, opencodeBaseUrl, harnessToken } = contextOf(sessionId);
      const waitingNow = () => useSessionActivityStore.getState().waitingByWorkspaceId[workspaceId]?.[sessionId] ?? null;
      let last = waitingNow();
      const unsubscribe = useSessionActivityStore.subscribe(() => {
        const kind = waitingNow();
        if (kind === last) return;
        last = kind;
        onWaiting(kind);
      });
      const release = ensureWorkspaceSessionSync({
        workspaceId,
        baseUrl: opencodeBaseUrl,
        harnessToken,
        onSessionStatus: (update) => {
          if (update.sessionId === sessionId) onStatus(update.status.type === "idle" ? "idle" : "busy");
        },
      });
      return () => {
        unsubscribe();
        release();
      };
    },
    async finalText(sessionId) {
      const { opencodeBaseUrl, harnessToken } = contextOf(sessionId);
      const snapshot = await composeNativeSessionSnapshot({ opencodeBaseUrl, token: harnessToken }, sessionId, { limit: 140 });
      return harnessTurnResult(snapshotToUIMessages(snapshot));
    },
    reloadSessions,
    focusedSession() {
      if (!focused || !context) return null;
      contexts.set(focused.id, context);
      const status = useSessionActivityStore.getState().getStatus(context.workspaceId, focused.id);
      return { ...focused, workspaceId: context.workspaceId, busy: status !== "idle" && status !== "error" };
    },
  };
}
