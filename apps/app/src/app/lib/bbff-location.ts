// Location consent for the assistant's optional "local suggestions" tool: one row of
// `public.user_consent` per signed-in BBFF user.
//
// The desktop stores ONLY a city/region the user typed. It never asks the operating system for a
// position and never writes coordinates. Every call goes through the data client with the
// signed-in user's own token, so row-level security (`consent_own`) limits it to the user's row.
// The chat Edge Function reads the stored consent and forwards `region`; the client never sends it.
//
// PRIVACY: the region is personal data. This module never logs it and never puts it in an error
// message. Nothing here has been checked against the live table.

import { BbffDataError, createBbffDataClient, type BbffDataDeps } from "./bbff-data";
import { sessionUserId } from "./bbff-personas";
import { getSharedAccessTokenProvider } from "./bbff-session";
import type { SupabaseSession } from "./supabase-auth";

export const REGION_MIN_LENGTH = 2;
export const REGION_MAX_LENGTH = 80;

export type RegionRejection = "too_short" | "too_long" | "invalid_chars";

export type RegionValidation = { ok: true; value: string } | { ok: false; reason: RegionRejection };

// Letters and marks of any language, decimal digits, space, comma, period, hyphen, apostrophe.
const ALLOWED_REGION = /^[\p{L}\p{M}\p{Nd} ,.'-]+$/u;
// A word that is a dotted name like `example.com` or `x.y` (a trailing period, as in `D.C.`, is fine).
const DOMAIN_LIKE_WORD = /(?:^|[ ,])[^ ,.]+(?:\.[^ ,.]+)+(?=$|[ ,])/u;
const CONTROL_CHARACTER = /\p{Cc}/u;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{Nd}]/u;

/**
 * Trims and collapses spaces, then accepts 2..80 characters of letters (any language), digits,
 * space, comma, period, hyphen and apostrophe. Control characters (newlines too), brackets, `:` `/`
 * `@` and the like, dotted web names, and text with no letter or digit are rejected. The Edge Function
 * repeats these rules.
 */
export function validateRegion(text: unknown): RegionValidation {
  if (typeof text !== "string" || CONTROL_CHARACTER.test(text)) return { ok: false, reason: "invalid_chars" };
  const value = text.trim().replace(/\s+/g, " ");
  const length = Array.from(value).length;
  if (length < REGION_MIN_LENGTH) return { ok: false, reason: "too_short" };
  if (length > REGION_MAX_LENGTH) return { ok: false, reason: "too_long" };
  if (!ALLOWED_REGION.test(value) || !HAS_LETTER_OR_DIGIT.test(value) || DOMAIN_LIKE_WORD.test(value)) {
    return { ok: false, reason: "invalid_chars" };
  }
  return { ok: true, value };
}

/** i18n key of the field-level message for a rejected region. */
export function regionRejectionKey(reason: RegionRejection): string {
  return `bbff_feature.location.field_${reason}`;
}

/** i18n key of a short message for a failed consent call. */
export function locationErrorKey(error: unknown): string {
  const kind = error instanceof BbffDataError ? error.kind : "server";
  return `bbff_feature.location.error_${kind}`;
}

/** What the app needs to know about the stored consent. Coordinates are never exposed, only whether any exist. */
export type BbffLocationConsent = {
  /** Consent is on (`ad_location`). */
  enabled: boolean;
  /** The stored region text, or null. */
  region: string | null;
  /** The web app saved an exact-position consent (`precise_location`). */
  precise: boolean;
  /** Exact coordinates are stored (set by the web app). */
  hasCoordinates: boolean;
};

export type BbffLocationApi = {
  /** The signed-in user's own row, or null when there is none. */
  get(signal?: AbortSignal): Promise<BbffLocationConsent | null>;
  /** Turns consent on with a typed city/region (validated again here). */
  grant(region: string): Promise<BbffLocationConsent>;
  /** Turns consent off and clears the region, the precise flag and any coordinates. */
  revoke(): Promise<BbffLocationConsent>;
  /** Keeps consent and region, clears the precise flag and any coordinates. */
  dropPrecise(): Promise<BbffLocationConsent>;
};

const TABLE = "user_consent";
const COLUMNS = "ad_location,region,precise_location,lat,lon";

function mapRow(row: unknown): BbffLocationConsent | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const region = typeof r.region === "string" && r.region.trim() ? r.region.trim() : null;
  return {
    enabled: r.ad_location === true,
    region,
    precise: r.precise_location === true,
    hasCoordinates: r.lat != null || r.lon != null,
  };
}

export function createBbffLocationApi(deps?: BbffDataDeps): BbffLocationApi {
  const client = createBbffDataClient(deps);
  const tokens = () => deps?.tokenProvider ?? getSharedAccessTokenProvider();

  /** The owner id comes from the signed-in session, never from the form. */
  async function signedInUserId(): Promise<string> {
    let session: SupabaseSession | null;
    try {
      session = await tokens().getSession();
    } catch {
      throw new BbffDataError("network");
    }
    const id = sessionUserId(session);
    if (!id) throw new BbffDataError("unauthorized", undefined, "Not signed in.");
    return id;
  }

  async function saved(rows: unknown[]): Promise<BbffLocationConsent> {
    const consent = mapRow(rows[0]);
    if (!consent) throw new BbffDataError("server");
    return consent;
  }

  return {
    async get(signal) {
      const userId = await signedInUserId();
      const rows = await client.select(TABLE, { columns: COLUMNS, filters: { user_id: { eq: userId } }, limit: 1, signal });
      return mapRow(rows[0]);
    },

    async grant(region) {
      const checked = validateRegion(region);
      // The message never contains the text.
      if (!checked.ok) throw new BbffDataError("bad_request", undefined, "Invalid region.");
      const userId = await signedInUserId();
      const now = new Date().toISOString();
      return saved(
        await client.upsert(
          TABLE,
          {
            user_id: userId,
            ad_location: true,
            precise_location: false,
            region: checked.value,
            lat: null,
            lon: null,
            granted_at: now,
            updated_at: now,
          },
          { onConflict: "user_id", columns: COLUMNS },
        ),
      );
    },

    async revoke() {
      const userId = await signedInUserId();
      return saved(
        await client.upsert(
          TABLE,
          {
            user_id: userId,
            ad_location: false,
            precise_location: false,
            region: null,
            lat: null,
            lon: null,
            granted_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id", columns: COLUMNS },
        ),
      );
    },

    async dropPrecise() {
      const userId = await signedInUserId();
      const rows = await client.update(
        TABLE,
        { precise_location: false, lat: null, lon: null, updated_at: new Date().toISOString() },
        { filters: { user_id: { eq: userId } }, columns: COLUMNS },
      );
      // RLS hides other rows, so an empty answer means there is no row of yours.
      if (rows.length === 0) throw new BbffDataError("not_found");
      return saved(rows);
    },
  };
}
