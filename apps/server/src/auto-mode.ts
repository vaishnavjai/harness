/**
 * Auto mode: for ONE chat, the server answers "once" to permission requests
 * this classifier can prove are safe by tool name, command text, or external-folder path.
 * Everything else, and anything it does not recognise, keeps asking.
 *
 * State lives in memory only: it ends on explicit off, on server restart, or
 * after the TTL. It never touches session rules or the client reply gate.
 *
 * Honest limit: granted folders can then be edited by tools the engine allows;
 * deletes still go through bash and tool-name checks, which can miss intent.
 */
import { RISKY_BASH_VERBS, bashPatternsForVerb } from "./tool-risk.js";
import { isAutoModeExternalDirectoryAllowed } from "./auto-mode-paths.js";

export const AUTO_MODE_TTL_MS = 8 * 60 * 60 * 1000;
export const AUTO_MODE_MAX_SESSIONS = 200;
/** Longer command text is not checked; it keeps asking. */
const MAX_BASH_TEXT = 16_384;

type RiskyBashVerb = (typeof RISKY_BASH_VERBS)[number];

/** Shared risky verbs that fetch or connect but neither delete nor publish by name: auto mode may answer them. */
export const AUTO_MODE_NETWORK_BASH_VERBS = [
  "curl", "wget", "Invoke-WebRequest", "iwr", "Invoke-RestMethod", "irm", "ssh", "scp", "sftp", "ftp", "nc", "ncat", "telnet",
] as const satisfies readonly RiskyBashVerb[];

/** Irreversible outward actions (publish, push, mail): always ask. */
export const AUTO_MODE_PUBLISH_BASH_VERBS = [
  "git push", "npm publish", "pnpm publish", "yarn publish", "bun publish", "twine upload", "docker push", "gh", "sendmail", "mail",
] as const satisfies readonly RiskyBashVerb[];

/**
 * Delete class: every other verb of the shared risky list, so a verb added
 * there later stops auto mode until someone classifies it. Plus PowerShell
 * `Remove-*` verbs and `-delete` / `--delete` flags (find, rsync, git push).
 */
export const AUTO_MODE_DELETE_BASH_VERBS: readonly string[] = [
  ...RISKY_BASH_VERBS.filter((verb) =>
    !(AUTO_MODE_NETWORK_BASH_VERBS as readonly string[]).includes(verb) &&
    !(AUTO_MODE_PUBLISH_BASH_VERBS as readonly string[]).includes(verb)),
  "Remove-",
  "-delete",
  "--delete",
];

/** Plugin/MCP tool-name words (token prefixes) that mean delete. */
export const AUTO_MODE_TOOL_DELETE_WORDS = [
  "delete", "remove", "destroy", "drop", "purge", "wipe", "erase", "truncate", "clear", "unlink", "revoke",
] as const;

/** Plugin/MCP tool-name words (token prefixes) that mean money. `send` alone is allowed on purpose. */
export const AUTO_MODE_TOOL_MONEY_WORDS = [
  "cancel", "buy", "purchase", "order", "checkout", "pay", "payment", "charge", "refund", "transfer", "withdraw",
  "deposit", "subscribe", "subscription", "invoice", "bid", "trade", "send_money",
] as const;

/** Engine permission keys that are not plugin/MCP tools, even when they contain `_`. */
export const ENGINE_BUILTIN_PERMISSIONS: ReadonlySet<string> = new Set([
  "read", "edit", "write", "glob", "grep", "list", "bash", "task", "external_directory", "todowrite", "todoread",
  "question", "webfetch", "websearch", "codesearch", "lsp", "doom_loop", "skill", "apply_patch", "multiedit", "patch",
]);

export type AutoModeStopReason = "delete" | "money" | "publish" | "not_auto_class";
export type AutoModeVerdict = { approve: true } | { approve: false; reason: AutoModeStopReason };

/** The engine's wildcard: `*` is anything, everything else literal, case-insensitive (as on Windows). */
function globToRegExp(glob: string): RegExp {
  const source = glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[\\s\\S]*");
  return new RegExp(`^${source}$`, "i");
}

const compileVerbs = (verbs: readonly string[]) => verbs.flatMap((verb) => bashPatternsForVerb(verb).map(globToRegExp));
const DELETE_BASH = compileVerbs(AUTO_MODE_DELETE_BASH_VERBS);
const PUBLISH_BASH = compileVerbs(AUTO_MODE_PUBLISH_BASH_VERBS);

/** Lowercase tokens split on `_`, `-`, other punctuation and camelCase boundaries. */
export function toolNameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// A word matches the start of a token, so `payments` and `refunds` stop too.
const hasWord = (tokens: string[], words: readonly string[]) => {
  const joined = `_${tokens.join("_")}`;
  return words.some((word) => joined.includes(`_${word}`));
};

export function classifyAutoModeRequest(permission: string, patterns: readonly string[], command?: string): AutoModeVerdict {
  if (permission === "external_directory") {
    return patterns.length > 0 && patterns.every((pattern) => isAutoModeExternalDirectoryAllowed(pattern))
      ? { approve: true }
      : { approve: false, reason: "not_auto_class" };
  }
  if (permission === "bash") {
    const texts = [...patterns, ...(command ? [command] : [])].map((text) => text.replace(/\s+/g, " ")).filter((text) => text.trim());
    if (texts.length === 0 || texts.some((text) => text.length > MAX_BASH_TEXT)) return { approve: false, reason: "not_auto_class" };
    if (texts.some((text) => DELETE_BASH.some((re) => re.test(text)))) return { approve: false, reason: "delete" };
    if (texts.some((text) => PUBLISH_BASH.some((re) => re.test(text)))) return { approve: false, reason: "publish" };
    return { approve: true };
  }
  const tokens = toolNameTokens(permission);
  if (hasWord(tokens, AUTO_MODE_TOOL_DELETE_WORDS)) return { approve: false, reason: "delete" };
  if (hasWord(tokens, AUTO_MODE_TOOL_MONEY_WORDS)) return { approve: false, reason: "money" };
  if (!permission.includes("_") || ENGINE_BUILTIN_PERMISSIONS.has(permission)) return { approve: false, reason: "not_auto_class" };
  return { approve: true };
}

const MAX_DECISIONS = 1_000;

export type AutoModeRequest = { id: string; sessionId: string; permission: string; patterns: string[]; command?: string };

/**
 * What the server does with one ask. `leave` waits for the person; `refuse`
 * is an unattended run's automatic rejection. A decision is final per request id.
 */
export type AutoModeDecision =
  | { action: "approve" }
  | { action: "refuse"; reason: AutoModeStopReason }
  | { action: "leave"; reason: AutoModeStopReason | "off" | "reply_failed" };

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];

/** Read the fields a decision needs from an engine permission request; null when it is not one. */
export function autoModeRequestFromEngine(raw: Record<string, unknown>): AutoModeRequest | null {
  const id = typeof raw.id === "string" ? raw.id : "";
  const sessionId = typeof raw.sessionID === "string" ? raw.sessionID : typeof raw.sessionId === "string" ? raw.sessionId : "";
  const permission = typeof raw.permission === "string" ? raw.permission : "";
  if (!id || !sessionId || !permission) return null;
  const metadata = typeof raw.metadata === "object" && raw.metadata !== null ? (raw.metadata as Record<string, unknown>) : null;
  const command = typeof metadata?.command === "string" ? metadata.command : undefined;
  return { id, sessionId, permission, patterns: stringList(raw.patterns), ...(command === undefined ? {} : { command }) };
}

export type AutoModeRefusal = { permission: string; target: string; reason: string };
const MAX_REFUSALS = 20;
/** `unattended`: nobody can answer, so asks that auto mode would leave waiting are rejected and listed in `refused`. */
export type AutoModeState = { enabledAt: number; expiresAt: number; unattended?: boolean; refused?: AutoModeRefusal[] };

export function createAutoModeStore(options: { now?: () => number; ttlMs?: number; maxSessions?: number } = {}) {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? AUTO_MODE_TTL_MS;
  const maxSessions = options.maxSessions ?? AUTO_MODE_MAX_SESSIONS;
  const sessions = new Map<string, AutoModeState>();
  const listeners = new Set<(sessionId: string) => void>();
  const decisions = new Map<string, AutoModeDecision>();
  const get = (sessionId: string): AutoModeState | null => {
    const state = sessions.get(sessionId);
    if (state && now() >= state.expiresAt) {
      sessions.delete(sessionId);
      return null;
    }
    return state ?? null;
  };
  return {
    get,
    enable(sessionId: string, options: { unattended?: boolean } = {}): AutoModeState {
      sessions.delete(sessionId);
      if (sessions.size >= maxSessions) {
        const oldest = sessions.keys().next().value;
        if (oldest !== undefined) sessions.delete(oldest);
      }
      const enabledAt = now();
      const state: AutoModeState = { enabledAt, expiresAt: enabledAt + ttlMs, ...(options.unattended ? { unattended: true, refused: [] } : {}) };
      sessions.set(sessionId, state);
      for (const listener of listeners) listener(sessionId);
      return state;
    },
    /** Remember one automatic refusal for an unattended session (capped). */
    refuse(sessionId: string, refusal: AutoModeRefusal): void {
      const refused = sessions.get(sessionId)?.refused;
      if (refused && refused.length < MAX_REFUSALS) refused.push({ ...refusal, target: refusal.target.slice(0, 80) });
    },
    /**
     * The one answer for this ask, remembered by request id so every reader of
     * the store (the recorder that replies, the stream that flags) agrees.
     */
    decide(request: AutoModeRequest): AutoModeDecision {
      const known = decisions.get(request.id);
      if (known) return known;
      const state = get(request.sessionId);
      if (!state) return { action: "leave", reason: "off" };
      const verdict = classifyAutoModeRequest(request.permission, request.patterns, request.command);
      const decision: AutoModeDecision = verdict.approve
        ? { action: "approve" }
        : state.unattended
          ? { action: "refuse", reason: verdict.reason }
          : { action: "leave", reason: verdict.reason };
      if (decisions.size >= MAX_DECISIONS) decisions.delete(decisions.keys().next().value!);
      decisions.set(request.id, decision);
      return decision;
    },
    /** The reply failed, so the person is asked after all. */
    abandon(requestId: string): void {
      decisions.set(requestId, { action: "leave", reason: "reply_failed" });
    },
    disable(sessionId: string): boolean {
      return sessions.delete(sessionId);
    },
    /** Called after each enable, so requests already waiting in that chat get answered too. */
    onEnabled(listener: (sessionId: string) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type AutoModeStore = ReturnType<typeof createAutoModeStore>;

/** The process-wide store: the routes write it, the permission recorder reads it. */
export const autoModeStore = createAutoModeStore();

/**
 * Mark an engine permission ask the server will answer itself, so the app can
 * leave it out of "waiting for you" without a timer. Other asks pass through.
 */
export function withAutoAnswerFlag(ask: Record<string, unknown>, store: AutoModeStore = autoModeStore): Record<string, unknown> {
  const request = autoModeRequestFromEngine(ask);
  if (!request || store.decide(request).action === "leave") return ask;
  return { ...ask, harnessAutoAnswer: true };
}

const SESSION_ID = /^[A-Za-z0-9_-]{1,200}$/;
export const isValidAutoModeSessionId = (value: unknown): value is string => typeof value === "string" && SESSION_ID.test(value);
