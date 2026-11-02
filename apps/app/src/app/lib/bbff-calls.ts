// Calls: rows of `public.call_recordings` for the signed-in BBFF user, and their audio.
//
// The list comes through the data client; row-level security limits it to the user's own rows.
// The audio is a private storage object: `fetchAudio` downloads it with the user's own token (the
// storage policy only lets a user read objects whose first folder is their own id) and hands back a
// Blob, because the app window cancels remote media, so the page plays it from a `blob:` URL.
//
// Nothing here has been checked against the live service. This module never logs the storage
// path, the transcript or the token.

import { BbffDataError, createBbffDataClient, type BbffDataDeps } from "./bbff-data";
import { sessionUserId } from "./bbff-personas";
import { getSharedAccessTokenProvider } from "./bbff-session";
import { parseReminderTime } from "./reminders";

/** A call-recording row, with the timestamp as epoch milliseconds. */
export type BbffCall = {
  id: string;
  createdAt: number;
  durationSec: number | null;
  endedReason: string | null;
  transcript: string | null;
  /** True when the row has a storage path, i.e. there is a recording to play. */
  hasAudio: boolean;
  /** Internal: where the audio lives. Never shown; `fetchAudio` validates it before use. */
  storagePath: string | null;
};

/** Most calls the list returns (newest first). There is no paging. */
export const CALL_LIST_LIMIT = 100;
/** A recording larger than this is not downloaded (100 MB). */
export const CALL_AUDIO_MAX_BYTES = 100 * 1024 * 1024;

const TABLE = "call_recordings";
const BUCKET = "call-recordings";
const COLUMNS = "id,storage_path,duration_sec,ended_reason,transcript,created_at";
const KEY = "bbff_feature.calls.";

/** The recording is bigger than `CALL_AUDIO_MAX_BYTES`. Kind `bad_request`; the page shows its own message. */
export class BbffCallTooLargeError extends BbffDataError {
  constructor() {
    super("bad_request", undefined, "recording too large to play here");
    this.name = "BbffCallTooLargeError";
  }
}

function cleanPath(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** Maps a database row; null when it has no id or no readable `created_at`. */
export function mapCallRow(row: unknown): BbffCall | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const createdAt = parseReminderTime(r.created_at);
  if (!id || createdAt === null) return null;
  const storagePath = cleanPath(r.storage_path);
  const reason = typeof r.ended_reason === "string" ? r.ended_reason.trim() : "";
  return {
    id,
    createdAt,
    durationSec: typeof r.duration_sec === "number" && Number.isFinite(r.duration_sec) && r.duration_sec >= 0 ? r.duration_sec : null,
    endedReason: reason || null,
    transcript: typeof r.transcript === "string" && r.transcript.trim() ? r.transcript : null,
    hasAudio: storagePath !== null,
    storagePath,
  };
}

/** m:ss, h:mm:ss from one hour on, "--" when the length is unknown. */
export function formatCallDuration(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "--";
  const total = Math.floor(sec);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

const KNOWN_ENDED_REASONS = new Set([
  "customer-ended-call",
  "assistant-ended-call",
  "voicemail",
  "customer-did-not-answer",
  "customer-busy",
  "silence-timed-out",
  "exceeded-max-duration",
]);

/**
 * The i18n key (and its params) that says how a call ended. A known telephony value has its own key;
 * anything else uses the generic key with the raw value, dashes turned into spaces.
 */
export function describeEndedReason(reason: string | null | undefined): { key: string; params?: { reason: string } } {
  const raw = typeof reason === "string" ? reason.trim() : "";
  if (!raw) return { key: `${KEY}reason_unknown` };
  const known = raw.toLowerCase();
  if (KNOWN_ENDED_REASONS.has(known)) return { key: `${KEY}reason_${known.replace(/-/g, "_")}` };
  return { key: `${KEY}reason_other`, params: { reason: raw.slice(0, 80).replace(/-/g, " ") } };
}

/** i18n key of a short message for a failed calls request. */
export function callErrorKey(error: unknown): string {
  if (error instanceof BbffCallTooLargeError) return `${KEY}error_too_large`;
  const kind = error instanceof BbffDataError ? error.kind : "server";
  return `${KEY}error_${kind}`;
}

/**
 * The URL-encoded object path for a stored `storage_path`. Throws `bad_request` for an empty path, a
 * backslash, a leading slash, an empty, `.` or `..` segment, or a path with fewer than two segments
 * (the first one is the owner's folder). Each segment is `encodeURIComponent`-encoded.
 */
export function encodeRecordingPath(storagePath: unknown): { segments: string[]; encoded: string } {
  const bad = () => new BbffDataError("bad_request", undefined, "This recording has an invalid storage path.");
  if (typeof storagePath !== "string" || !storagePath || storagePath.includes("\\")) throw bad();
  const segments = storagePath.split("/");
  if (segments.length < 2 || segments.some((s) => s === "" || s === "." || s === "..")) throw bad();
  try {
    return { segments, encoded: segments.map(encodeURIComponent).join("/") };
  } catch {
    throw bad(); // a lone surrogate cannot be encoded
  }
}

export type BbffCallsApi = {
  /** The user's newest calls first; at most 100 rows. */
  list(signal?: AbortSignal): Promise<BbffCall[]>;
  /** Downloads one recording. Pass the call, or its id (the row is then read first). */
  fetchAudio(target: string | Pick<BbffCall, "id" | "storagePath">, signal?: AbortSignal): Promise<Blob>;
};

/** Row-level security limits every call to the signed-in user's own rows and files. */
export function createBbffCallsApi(deps?: BbffDataDeps): BbffCallsApi {
  const client = createBbffDataClient(deps);
  const provider = () => deps?.tokenProvider ?? getSharedAccessTokenProvider();

  async function signedInUserId(): Promise<string> {
    let session;
    try {
      session = await provider().getSession();
    } catch {
      throw new BbffDataError("network");
    }
    const id = sessionUserId(session);
    if (!id) throw new BbffDataError("unauthorized", undefined, "Not signed in.");
    return id;
  }

  async function storagePathOf(target: string | Pick<BbffCall, "id" | "storagePath">, signal?: AbortSignal) {
    if (typeof target !== "string") return target.storagePath;
    if (!target.trim()) throw new BbffDataError("bad_request", undefined, "Invalid call id.");
    const row = await client.maybeSingle<unknown>(TABLE, { columns: "id,storage_path", filters: { id: { eq: target } }, signal });
    return cleanPath((row as { storage_path?: unknown } | null)?.storage_path);
  }

  return {
    async list(signal) {
      const rows = await client.select<unknown>(TABLE, {
        columns: COLUMNS,
        order: { column: "created_at", ascending: false },
        limit: CALL_LIST_LIMIT,
        signal,
      });
      return rows.flatMap((row) => mapCallRow(row) ?? []).sort((a, b) => b.createdAt - a.createdAt);
    },

    async fetchAudio(target, signal) {
      const storagePath = await storagePathOf(target, signal);
      if (!storagePath) throw new BbffDataError("not_found", undefined, "This call has no recording.");
      const { segments, encoded } = encodeRecordingPath(storagePath);
      // Row-level security would answer 404 for another user's folder; failing here says why.
      if (segments[0] !== (await signedInUserId())) {
        throw new BbffDataError("bad_request", undefined, "This recording does not belong to the signed-in user.");
      }

      const response = await client.download(`/storage/v1/object/authenticated/${BUCKET}/${encoded}`, { signal });
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > CALL_AUDIO_MAX_BYTES) {
        try {
          void response.body?.cancel().catch(() => undefined);
        } catch {
          // the stream is already closed
        }
        throw new BbffCallTooLargeError();
      }
      let blob: Blob;
      try {
        blob = await response.blob();
      } catch {
        throw new BbffDataError("network", response.status);
      }
      // No Content-Length (chunked) is only caught here, after the download.
      if (blob.size > CALL_AUDIO_MAX_BYTES) throw new BbffCallTooLargeError();
      return blob;
    },
  };
}
