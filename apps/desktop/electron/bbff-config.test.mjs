import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadBbffConfig } from "./bbff-config.mjs";

describe("loadBbffConfig", () => {
  it("returns empty strings when file is missing (ENOENT)", async () => {
    const config = await loadBbffConfig({
      readFile: async () => {
        const error = new Error("File not found");
        /** @type {any} */ (error).code = "ENOENT";
        throw error;
      },
      paths: ["/nonexistent/bbff-config.json"],
    });

    assert.deepEqual(config, { supabaseUrl: "", supabaseAnonKey: "" });
  });

  it("returns empty strings when content is bad JSON", async () => {
    const config = await loadBbffConfig({
      readFile: async () => "{ bad json: missing quotes",
      paths: ["/app/bbff-config.json"],
    });

    assert.deepEqual(config, { supabaseUrl: "", supabaseAnonKey: "" });
  });

  it("returns empty strings when schema has wrong types", async () => {
    // URL is a number
    const configNum = await loadBbffConfig({
      readFile: async () => JSON.stringify({ supabaseUrl: 12345, supabaseAnonKey: "abc" }),
      paths: ["/app/bbff-config.json"],
    });
    assert.deepEqual(configNum, { supabaseUrl: "", supabaseAnonKey: "" });

    // Root is array
    const configArr = await loadBbffConfig({
      readFile: async () => JSON.stringify(["not", "an", "object"]),
      paths: ["/app/bbff-config.json"],
    });
    assert.deepEqual(configArr, { supabaseUrl: "", supabaseAnonKey: "" });

    // Missing supabaseUrl
    const configMissingUrl = await loadBbffConfig({
      readFile: async () => JSON.stringify({ supabaseAnonKey: "abc" }),
      paths: ["/app/bbff-config.json"],
    });
    assert.deepEqual(configMissingUrl, { supabaseUrl: "", supabaseAnonKey: "" });
  });

  it("rejects non-loopback HTTP URLs", async () => {
    const config = await loadBbffConfig({
      readFile: async () => JSON.stringify({
        supabaseUrl: "http://example.com/api",
        supabaseAnonKey: "anon-key",
      }),
      paths: ["/app/bbff-config.json"],
    });

    assert.deepEqual(config, { supabaseUrl: "", supabaseAnonKey: "" });
  });

  it("loads a good configuration file with https and trims trailing slashes", async () => {
    const config = await loadBbffConfig({
      readFile: async () => JSON.stringify({
        supabaseUrl: "https://example.test/functions/v1/bbff-model///",
        supabaseAnonKey: "  anon-secret-key-123  ",
      }),
      paths: ["/app/bbff-config.json"],
    });

    assert.deepEqual(config, {
      supabaseUrl: "https://example.test/functions/v1/bbff-model",
      supabaseAnonKey: "anon-secret-key-123",
    });
  });

  it("accepts loopback HTTP URLs for local testing", async () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
      const config = await loadBbffConfig({
        readFile: async () => JSON.stringify({
          supabaseUrl: `http://${host}:54321/`,
          supabaseAnonKey: "anon-key",
        }),
        paths: ["/app/bbff-config.json"],
      });

      assert.deepEqual(config, {
        supabaseUrl: `http://${host}:54321`,
        supabaseAnonKey: "anon-key",
      });
    }
  });

  it("skips missing paths and reads the first existing valid candidate", async () => {
    const files = new Map([
      ["/second/bbff-config.json", JSON.stringify({
        supabaseUrl: "https://example.test",
        supabaseAnonKey: "key-2",
      })],
    ]);

    const config = await loadBbffConfig({
      readFile: async (p) => {
        if (!files.has(p)) throw new Error("ENOENT");
        return files.get(p);
      },
      paths: ["/first/missing.json", "/second/bbff-config.json", "/third/unused.json"],
    });

    assert.deepEqual(config, {
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "key-2",
    });
  });

  it("never throws when arguments are missing or malformed", async () => {
    assert.deepEqual(await loadBbffConfig(), { supabaseUrl: "", supabaseAnonKey: "" });
    assert.deepEqual(await loadBbffConfig({}), { supabaseUrl: "", supabaseAnonKey: "" });
    assert.deepEqual(
      await loadBbffConfig({ readFile: async () => "ok", paths: null }),
      { supabaseUrl: "", supabaseAnonKey: "" },
    );
  });
});
