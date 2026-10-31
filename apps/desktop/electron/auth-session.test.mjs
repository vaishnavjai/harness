import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  assertValidAuthSession,
  cleanAuthSession,
  clearAuthSession,
  readAuthSession,
  storeAuthSession,
} from "./auth-session.mjs";

function createFakeSecretStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async get(name) {
      return map.has(name) ? map.get(name) : null;
    },
    async set(name, value) {
      map.set(name, value);
    },
    async delete(name) {
      map.delete(name);
    },
    async has(name) {
      return map.has(name);
    },
  };
}

describe("auth session validator", () => {
  const validSession = {
    accessToken: "valid-access-token",
    refreshToken: "valid-refresh-token",
    expiresAt: 1893456000,
    user: {
      id: "usr_12345",
      email: "user@example.test",
    },
  };

  it("accepts a good session and keeps expected fields", () => {
    const cleaned = cleanAuthSession(validSession);
    assert.deepEqual(cleaned, validSession);
  });

  it("accepts a good session without user", () => {
    const { user, ...withoutUser } = validSession;
    const cleaned = cleanAuthSession(withoutUser);
    assert.deepEqual(cleaned, withoutUser);
  });

  it("drops extra fields from session root and user object", () => {
    const sessionWithExtras = {
      ...validSession,
      extraRootField: "drop-me",
      user: {
        ...validSession.user,
        role: "admin",
        metadata: { permissions: ["all"] },
      },
    };
    const cleaned = cleanAuthSession(sessionWithExtras);
    assert.deepEqual(cleaned, validSession);
    assert.equal(Object.keys(cleaned).sort().join(","), "accessToken,expiresAt,refreshToken,user");
    assert.equal(Object.keys(cleaned.user).sort().join(","), "email,id");
  });

  it("rejects non-object and null sessions", () => {
    assert.equal(cleanAuthSession(null), null);
    assert.equal(cleanAuthSession(undefined), null);
    assert.equal(cleanAuthSession("string"), null);
    assert.equal(cleanAuthSession(123), null);
    assert.equal(cleanAuthSession([]), null);
  });

  it("rejects missing or empty tokens", () => {
    assert.equal(cleanAuthSession({ ...validSession, accessToken: "" }), null);
    assert.equal(cleanAuthSession({ ...validSession, accessToken: null }), null);
    assert.equal(cleanAuthSession({ ...validSession, refreshToken: "" }), null);
    assert.equal(cleanAuthSession({ ...validSession, refreshToken: null }), null);
  });

  it("rejects oversize tokens", () => {
    const oversizeAccess = "a".repeat(8193);
    const oversizeRefresh = "r".repeat(2049);
    assert.equal(cleanAuthSession({ ...validSession, accessToken: oversizeAccess }), null);
    assert.equal(cleanAuthSession({ ...validSession, refreshToken: oversizeRefresh }), null);
  });

  it("rejects non-finite, zero or negative expiry", () => {
    assert.equal(cleanAuthSession({ ...validSession, expiresAt: 0 }), null);
    assert.equal(cleanAuthSession({ ...validSession, expiresAt: -10 }), null);
    assert.equal(cleanAuthSession({ ...validSession, expiresAt: Number.NaN }), null);
    assert.equal(cleanAuthSession({ ...validSession, expiresAt: Number.POSITIVE_INFINITY }), null);
    assert.equal(cleanAuthSession({ ...validSession, expiresAt: "1893456000" }), null);
  });

  it("rejects user with a number id or number email", () => {
    assert.equal(cleanAuthSession({ ...validSession, user: { id: 12345, email: "u@example.test" } }), null);
    assert.equal(cleanAuthSession({ ...validSession, user: { id: "usr_123", email: 9876 } }), null);
  });

  it("rejects user with oversize id or email", () => {
    assert.equal(cleanAuthSession({ ...validSession, user: { id: "x".repeat(321), email: "u@example.test" } }), null);
    assert.equal(cleanAuthSession({ ...validSession, user: { id: "usr_123", email: "e".repeat(321) } }), null);
  });

  it("rejects malformed user object", () => {
    assert.equal(cleanAuthSession({ ...validSession, user: null }), null);
    assert.equal(cleanAuthSession({ ...validSession, user: "not-an-object" }), null);
    assert.equal(cleanAuthSession({ ...validSession, user: ["id", "email"] }), null);
    assert.equal(cleanAuthSession({ ...validSession, user: { id: "usr_123" } }), null);
    assert.equal(cleanAuthSession({ ...validSession, user: { email: "u@example.test" } }), null);
  });
});

describe("auth session secret store commands", () => {
  const validSession = {
    accessToken: "super-secret-access-token",
    refreshToken: "super-secret-refresh-token",
    expiresAt: 1893456000,
    user: {
      id: "usr_42",
      email: "test@example.test",
    },
  };

  it("store then read round-trips through a fake secret store", async () => {
    const store = createFakeSecretStore();
    await storeAuthSession(store, validSession);
    const read = await readAuthSession(store);
    assert.deepEqual(read, validSession);
  });

  it("read returns null for missing session", async () => {
    const store = createFakeSecretStore();
    const read = await readAuthSession(store);
    assert.equal(read, null);
  });

  it("read returns null for non-JSON text", async () => {
    const store = createFakeSecretStore({ "auth.session": "this is not json {{" });
    const read = await readAuthSession(store);
    assert.equal(read, null);
  });

  it("read returns null for wrongly shaped object", async () => {
    const store = createFakeSecretStore({ "auth.session": JSON.stringify({ wrong: true }) });
    const read = await readAuthSession(store);
    assert.equal(read, null);
  });

  it("read returns null when store throws undecryptable error", async () => {
    const failingStore = {
      async get() {
        throw new Error("undecryptable ciphertext");
      },
      async set() {},
      async delete() {},
      async has() {},
    };
    const read = await readAuthSession(failingStore);
    assert.equal(read, null);
  });

  it("clear then read returns null", async () => {
    const store = createFakeSecretStore();
    await storeAuthSession(store, validSession);
    assert.notEqual(await readAuthSession(store), null);
    await clearAuthSession(store);
    assert.equal(await readAuthSession(store), null);
  });

  it("thrown error text equals invalid_auth_session and does not contain fake token or credentials", async () => {
    const store = createFakeSecretStore();
    const sensitiveToken = "leak-test-token-value-12345";
    const sensitiveEmail = "sensitive-user@leak-test.invalid";
    const invalidSession = {
      accessToken: sensitiveToken,
      refreshToken: "",
      expiresAt: 0,
      user: {
        id: 1234,
        email: sensitiveEmail,
      },
    };

    let caughtError = null;
    try {
      await storeAuthSession(store, invalidSession);
    } catch (err) {
      caughtError = err;
    }

    assert.ok(caughtError instanceof Error);
    assert.equal(caughtError.message, "invalid_auth_session");
    assert.equal(caughtError.message.includes(sensitiveToken), false);
    assert.equal(caughtError.message.includes(sensitiveEmail), false);
    assert.equal(String(caughtError).includes(sensitiveToken), false);
    assert.equal(String(caughtError).includes(sensitiveEmail), false);
  });
});
