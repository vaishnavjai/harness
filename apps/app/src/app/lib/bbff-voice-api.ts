// Calls to the two voice Edge Functions: a short-lived speech-to-text token and
// text-to-speech audio. Both go through the shared authorized fetch of the data
// client, so they carry the signed-in user's token and get the same single
// forced refresh on a 401.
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

/** The text-to-speech function accepts 1..600 characters per request. */
export const TTS_MAX_CHARACTERS = 600;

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

export type SttToken = { token: string; expiresAt: number };

export type BbffVoiceApi = {
  fetchSttToken(signal?: AbortSignal): Promise<SttToken>;
  synthesizeSpeech(text: string, signal?: AbortSignal): Promise<ArrayBuffer>;
};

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

/** Maps a non-2xx answer of either voice function to a typed error. */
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
    async fetchSttToken(signal) {
      const response = await authorizedFetch("/functions/v1/bbff-stt-token", { method: "POST", signal });
      if (!response.ok) throw await voiceFailure(response);
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new BbffVoiceError("server", response.status, "unavailable");
      }
      const { token, expiresAt } = (body ?? {}) as { token?: unknown; expiresAt?: unknown };
      if (typeof token !== "string" || token === "" || typeof expiresAt !== "number") {
        throw new BbffVoiceError("server", response.status, "unavailable");
      }
      return { token, expiresAt };
    },

    async synthesizeSpeech(text, signal) {
      if (typeof text !== "string" || text.length < 1 || text.length > TTS_MAX_CHARACTERS) {
        throw new BbffDataError("bad_request", undefined, `Speech text must be 1 to ${TTS_MAX_CHARACTERS} characters.`);
      }
      const response = await authorizedFetch("/functions/v1/bbff-tts", {
        method: "POST",
        body: JSON.stringify({ text }),
        signal,
      });
      if (!response.ok) throw await voiceFailure(response);
      let audio: ArrayBuffer;
      try {
        audio = await response.arrayBuffer();
      } catch {
        throw new BbffDataError("network");
      }
      if (audio.byteLength === 0) throw new BbffVoiceError("server", response.status, "unavailable");
      return audio;
    },
  };
}

let sharedVoiceApi: BbffVoiceApi | null = null;

/** The app-wide voice API, bound to the shared token provider the chat uses. */
export function getBbffVoiceApi(): BbffVoiceApi {
  if (!sharedVoiceApi) sharedVoiceApi = createBbffVoiceApi();
  return sharedVoiceApi;
}

export function fetchSttToken(signal?: AbortSignal): Promise<SttToken> {
  return getBbffVoiceApi().fetchSttToken(signal);
}

export function synthesizeSpeech(text: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  return getBbffVoiceApi().synthesizeSpeech(text, signal);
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
