/**
 * Auth session persistence and validation helpers for the Electron main process.
 *
 * Keeps the session encrypted in the desktop secret store, never in plaintext.
 * Validates shapes strictly and guarantees no tokens or emails leak into
 * logs, audit records or error messages.
 */

const MAX_ACCESS_TOKEN_LENGTH = 8192;
const MAX_REFRESH_TOKEN_LENGTH = 2048;
const MAX_USER_FIELD_LENGTH = 320;

/**
 * Validates and cleans an auth session object.
 * Returns a new object containing only accessToken, refreshToken, expiresAt,
 * and optional user (id, email), or null if the session shape is invalid.
 *
 * @param {unknown} session
 * @returns {{ accessToken: string, refreshToken: string, expiresAt: number, user?: { id: string, email: string } } | null}
 */
export function cleanAuthSession(session) {
  if (typeof session !== "object" || session === null || Array.isArray(session)) {
    return null;
  }

  const { accessToken, refreshToken, expiresAt, user } = /** @type {Record<string, unknown>} */ (session);

  if (
    typeof accessToken !== "string" ||
    accessToken.length === 0 ||
    accessToken.length > MAX_ACCESS_TOKEN_LENGTH
  ) {
    return null;
  }

  if (
    typeof refreshToken !== "string" ||
    refreshToken.length === 0 ||
    refreshToken.length > MAX_REFRESH_TOKEN_LENGTH
  ) {
    return null;
  }

  if (
    typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= 0
  ) {
    return null;
  }

  /** @type {{ accessToken: string, refreshToken: string, expiresAt: number, user?: { id: string, email: string } }} */
  const cleaned = {
    accessToken,
    refreshToken,
    expiresAt,
  };

  if (user !== undefined) {
    if (typeof user !== "object" || user === null || Array.isArray(user)) {
      return null;
    }
    const { id, email } = /** @type {Record<string, unknown>} */ (user);
    if (typeof id !== "string" || id.length > MAX_USER_FIELD_LENGTH) {
      return null;
    }
    if (typeof email !== "string" || email.length > MAX_USER_FIELD_LENGTH) {
      return null;
    }
    cleaned.user = { id, email };
  }

  return cleaned;
}

/**
 * Validates the session and throws a fixed error if invalid.
 *
 * @param {unknown} session
 * @returns {{ accessToken: string, refreshToken: string, expiresAt: number, user?: { id: string, email: string } }}
 */
export function assertValidAuthSession(session) {
  const cleaned = cleanAuthSession(session);
  if (!cleaned) {
    throw new Error("invalid_auth_session");
  }
  return cleaned;
}

/**
 * Stores the cleaned session in the secret store under "auth.session".
 * Throws "invalid_auth_session" if the input session is malformed.
 *
 * @param {{ set: (name: string, value: string) => Promise<void> }} secretStore
 * @param {unknown} session
 * @returns {Promise<void>}
 */
export async function storeAuthSession(secretStore, session) {
  const cleaned = assertValidAuthSession(session);
  await secretStore.set("auth.session", JSON.stringify(cleaned));
}

/**
 * Reads the session from the secret store under "auth.session".
 * Returns the parsed, validated session or null when missing, corrupt,
 * wrongly shaped or undecryptable. Never throws.
 *
 * @param {{ get: (name: string) => Promise<string | null> }} secretStore
 * @returns {Promise<{ accessToken: string, refreshToken: string, expiresAt: number, user?: { id: string, email: string } } | null>}
 */
export async function readAuthSession(secretStore) {
  try {
    const raw = await secretStore.get("auth.session");
    if (typeof raw !== "string" || !raw) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    return cleanAuthSession(parsed);
  } catch {
    return null;
  }
}

/**
 * Clears the session from the secret store under "auth.session".
 *
 * @param {{ delete: (name: string) => Promise<void> }} secretStore
 * @returns {Promise<void>}
 */
export async function clearAuthSession(secretStore) {
  await secretStore.delete("auth.session");
}
