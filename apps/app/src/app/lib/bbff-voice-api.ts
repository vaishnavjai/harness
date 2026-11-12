// Call to the voice Edge Function that mints a short-lived signed WebSocket URL for
// the voice agent. It goes through the shared authorized fetch of the data client,
// so it carries the signed-in user's token and gets the same single forced
// refresh on a 401.
//
// Privacy: nothing here logs. Error messages are fixed text; a response body is
// only read to pick the error code and is never copied into an error.

import {
  BbffDataError,
  bbffDataErrorKindForStatus,
  createBbffAuthorizedFetch,
  type BbffDataDeps,
  type BbffDataErrorKind,
} from "./bbff-data";

export type BbffVoiceReason = "not_configured" | "rate_limited" | "daily_limit" | "unavailable";

export class BbffVoiceError extends BbffDataError {
  reason?: BbffVoiceReason;
  /** Seconds from the `Retry-After` header of a 429, when the server sent a valid one. */
  retryAfterSeconds?: number;

  constructor(kind: BbffDataErrorKind, status?: number, reason?: BbffVoiceReason, retryAfterSeconds?: number) {
    super(kind, status, `Voice request failed: ${reason ?? kind}${status ? ` (${status})` : ""}`);
    this.name = "BbffVoiceError";
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A signed WebSocket URL for one voice agent session. It is a credential: never log it or put it in a message. */
export type AgentSession = { signedUrl: string; expiresAt: number };

export type BbffVoiceApi = {
  fetchAgentSession(signal?: AbortSignal): Promise<AgentSession>;
};

/** The voice agent's socket (the signed URL points here). The host is on the desktop egress allow-list. */
export const AGENT_SOCKET_URL = "wss://api.elevenlabs.io/v1/convai/conversation";

/** Only the voice agent's own host over wss: is ever opened, whatever the function answers. */
function isAgentSocketUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const own = new URL(AGENT_SOCKET_URL);
    return url.protocol === own.protocol && url.hostname === own.hostname && url.username === "" && url.password === "" && url.port === "";
  } catch {
    return false;
  }
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    const code = (body as { error?: unknown } | null)?.error;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

function retryAfterSeconds(response: Response): number | undefined {
  const raw = response.headers.get("Retry-After");
  if (raw === null || raw.trim() === "") return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : undefined;
}

/** Maps a non-2xx answer of the voice function to a typed error. */
async function voiceFailure(response: Response): Promise<BbffVoiceError> {
  const status = response.status;
  const code = await errorCode(response);
  const kind = bbffDataErrorKindForStatus(status);
  let reason: BbffVoiceReason | undefined;
  if (code === "daily_limit_reached") reason = "daily_limit";
  else if (status === 429) reason = "rate_limited";
  else if (code === "voice_not_configured" || code === "not_configured") reason = "not_configured";
  else if (status >= 500) reason = "unavailable"; // rate_limit_unavailable, upstream_error, anything else
  return new BbffVoiceError(kind, status, reason, status === 429 ? retryAfterSeconds(response) : undefined);
}

export function createBbffVoiceApi(deps?: BbffDataDeps): BbffVoiceApi {
  const authorizedFetch = createBbffAuthorizedFetch(deps);

  return {
    async fetchAgentSession(signal) {
      const response = await authorizedFetch("/functions/v1/bbff-voice-agent-token", { method: "POST", signal });
      if (!response.ok) throw await voiceFailure(response);
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new BbffVoiceError("server", response.status, "unavailable");
      }
      const { signedUrl, expiresAt } = (body ?? {}) as { signedUrl?: unknown; expiresAt?: unknown };
      if (typeof signedUrl !== "string" || typeof expiresAt !== "number" || !isAgentSocketUrl(signedUrl)) {
        throw new BbffVoiceError("server", response.status, "unavailable");
      }
      return { signedUrl, expiresAt };
    },
  };
}

let sharedVoiceApi: BbffVoiceApi | null = null;

/** The app-wide voice API, bound to the shared token provider the chat uses. */
export function getBbffVoiceApi(): BbffVoiceApi {
  if (!sharedVoiceApi) sharedVoiceApi = createBbffVoiceApi();
  return sharedVoiceApi;
}

export function fetchAgentSession(signal?: AbortSignal): Promise<AgentSession> {
  return getBbffVoiceApi().fetchAgentSession(signal);
}

/** i18n key of a short message for a failed voice call. */
export function voiceErrorKey(error: unknown): string {
  if (error instanceof BbffVoiceError && error.reason) return `bbff_voice.error_${error.reason}`;
  if (error instanceof BbffDataError) {
    if (error.kind === "unauthorized") return "bbff_voice.error_unauthorized";
    if (error.kind === "network") return "bbff_voice.error_network";
    if (error.kind === "not_configured") return "bbff_voice.error_not_configured";
  }
  return "bbff_voice.error_server";
}
