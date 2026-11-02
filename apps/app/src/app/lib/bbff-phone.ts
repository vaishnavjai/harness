// Phone calls: link a phone with a code and set the calendar PIN (the user's `public.user_settings` row).
//
// Reading goes through the data client with the user's own token (row-level security limits it to the
// user's own row). Writing does not: the signed-in user may only write `user_id`, `timezone` and
// `updated_at` there, so a link code, the unlink and the PIN all go through the `bbff-phone` Edge
// Function, which holds the server-side key. Nothing in this app can write those columns.
//
// Privacy: this module never logs. The phone number is reduced to its last digits right here and the raw
// number goes no further. `pin_hash` is never selected: "a PIN is set" is asked as a filter
// (`pin_hash=not.is.null`) that returns only `user_id`, so the hash never leaves the database. A PIN
// exists only as the argument of `setPin` and the body of that one request; error messages are fixed text.
//
// Nothing here has been checked against the live service.

import { BbffDataError, createBbffDataClient, type BbffDataDeps } from "./bbff-data";
import { parseReminderTime } from "./reminders";

/** Same rule as the cloud app and the Edge Function: 4 to 6 ASCII digits. */
export const PIN_PATTERN = /^\d{4,6}$/;

export const PHONE_FUNCTION = "bbff-phone";

const TABLE = "user_settings";
// No pin_hash, no pin_fail_count: the screen needs neither.
const COLUMNS = "phone,phone_verified_at,phone_link_code,phone_link_expires_at,pin_locked";
const LINK_CODE_PATTERN = /^\d{6}$/;

export type BbffPhoneLinkCode = { code: string; expiresAt: number };

export type BbffPhoneState = {
  /** Last digits of the linked phone (4, or 2 for a very short number), null when there is none. */
  phoneLast4: string | null;
  /** True once the phone workflow has verified the number. */
  phoneVerified: boolean;
  /** The pending link code, only while it has not expired. */
  linkCode: BbffPhoneLinkCode | null;
  pinSet: boolean;
  pinLocked: boolean;
};

export type BbffPhoneApi = {
  getState(signal?: AbortSignal): Promise<BbffPhoneState>;
  /** A new 6-digit code, valid 10 minutes. */
  requestLinkCode(): Promise<BbffPhoneLinkCode>;
  unlink(): Promise<void>;
  /** Sets or resets the PIN (a reset also clears the lockout). */
  setPin(pin: string): Promise<void>;
};

/** True for 4 to 6 ASCII digits and nothing else. */
export function isValidPin(pin: unknown): pin is string {
  return typeof pin === "string" && PIN_PATTERN.test(pin);
}

/** A phone is linked for calls once it is on the row and verified. */
export function isPhoneLinked(state: Pick<BbffPhoneState, "phoneLast4" | "phoneVerified">): boolean {
  return state.phoneLast4 !== null && state.phoneVerified;
}

/** The last 4 digits of a phone number (last 2 when it has fewer than 6 digits), null without digits. */
export function maskPhone(phone: unknown): string | null {
  if (typeof phone !== "string") return null;
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  return digits.slice(digits.length >= 6 ? -4 : -2);
}

type SettingsRow = {
  phone?: unknown;
  phone_verified_at?: unknown;
  phone_link_code?: unknown;
  phone_link_expires_at?: unknown;
  pin_locked?: unknown;
};

/** Maps the user's row (null = no row yet) and the answer to "is a PIN set". */
export function mapPhoneState(row: SettingsRow | null | undefined, pinSet: boolean, now: number = Date.now()): BbffPhoneState {
  const expiresAt = parseReminderTime(row?.phone_link_expires_at);
  const code = row?.phone_link_code;
  const linkCode =
    typeof code === "string" && LINK_CODE_PATTERN.test(code) && expiresAt !== null && expiresAt > now
      ? { code, expiresAt }
      : null;
  return {
    phoneLast4: maskPhone(row?.phone),
    phoneVerified: parseReminderTime(row?.phone_verified_at) !== null,
    linkCode,
    pinSet,
    pinLocked: row?.pin_locked === true,
  };
}

/** i18n key of a short message for a failed phone request. */
export function phoneErrorKey(error: unknown): string {
  const kind = error instanceof BbffDataError ? error.kind : "server";
  return `bbff_feature.phone.error_${kind}`;
}

const badAnswer = () => new BbffDataError("server", undefined, "The phone service sent an unexpected answer.");

export function createBbffPhoneApi(deps?: BbffDataDeps): BbffPhoneApi {
  const client = createBbffDataClient(deps);

  // A non-2xx answer becomes a BbffDataError in the data client (400 bad_request, 401 unauthorized after
  // one token refresh, 429 rate_limited, 5xx server).
  const call = (body: Record<string, unknown>) => client.callFunction<unknown>(PHONE_FUNCTION, body);

  async function expectOk(body: Record<string, unknown>): Promise<void> {
    if (((await call(body)) as { ok?: unknown } | null)?.ok !== true) throw badAnswer();
  }

  return {
    async getState(signal) {
      // RLS limits both reads to the caller's own row, so neither needs a user id filter.
      const [row, withPin] = await Promise.all([
        client.maybeSingle<SettingsRow>(TABLE, { columns: COLUMNS, signal }),
        client.select<{ user_id?: unknown }>(TABLE, { columns: "user_id", filters: { pin_hash: { isNot: null } }, limit: 1, signal }),
      ]);
      return mapPhoneState(row, withPin.length > 0);
    },

    async requestLinkCode() {
      const answer = (await call({ action: "link_code" })) as { code?: unknown; expiresAt?: unknown } | null;
      if (
        typeof answer?.code !== "string" ||
        !LINK_CODE_PATTERN.test(answer.code) ||
        typeof answer.expiresAt !== "number" ||
        !Number.isFinite(answer.expiresAt)
      ) {
        throw badAnswer();
      }
      return { code: answer.code, expiresAt: answer.expiresAt };
    },

    unlink() {
      return expectOk({ action: "unlink" });
    },

    async setPin(pin) {
      // Fixed message: the PIN is never part of an error.
      if (!isValidPin(pin)) throw new BbffDataError("bad_request", undefined, "The PIN must be 4 to 6 digits.");
      await expectOk({ action: "set_pin", pin });
    },
  };
}
