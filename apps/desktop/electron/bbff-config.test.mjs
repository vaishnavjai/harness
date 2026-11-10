import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { bbffConfigPaths, loadBbffConfig } from "./bbff-config.mjs";

describe("bbffConfigPaths", () => {
  it("returns 4 candidate paths in packaged order with local file first and resources before electron dir", () => {
    const paths = bbffConfigPaths({
      isPackaged: true,
      resourcesPath: "/resources",
      electronDir: "/app/electron",
      join: path.posix.join,
    });

    assert.deepEqual(paths, [
      "/resources/bbff-config.local.json",
      "/resources/bbff-config.json",
      "/app/bbff-config.local.json",
      "/app/bbff-config.json",
    ]);
  });

  it("returns 2 entries and no resources entries when not packaged", () => {
    const paths = bbffConfigPaths({
      isPackaged: false,
      resourcesPath: "/resources",
      electronDir: "/app/electron",
      join: path.posix.join,
    });

    assert.deepEqual(paths, [
      "/app/bbff-config.local.json",
      "/app/bbff-config.json",
    ]);
  });

  it("returns 2 entries when packaged but resourcesPath is missing", () => {
    const paths = bbffConfigPaths({
      isPackaged: true,
      electronDir: "/app/electron",
      join: path.posix.join,
    });

    assert.deepEqual(paths, [
      "/app/bbff-config.local.json",
      "/app/bbff-config.json",
    ]);
  });

  it("treats an empty or non-string resourcesPath as absent", () => {
    for (const invalidResourcesPath of ["", "   ", null, undefined, 123, {}, []]) {
      const paths = bbffConfigPaths({
        isPackaged: true,
        resourcesPath: /** @type {any} */ (invalidResourcesPath),
        electronDir: "/app/electron",
        join: path.posix.join,
      });

      assert.deepEqual(paths, [
        "/app/bbff-config.local.json",
        "/app/bbff-config.json",
      ]);
    }
  });

  it("supports custom path joiner functions", () => {
    const fakeJoin = (...parts) => parts.join("/");
    const paths = bbffConfigPaths({
      isPackaged: true,
      resourcesPath: "/custom-resources",
      electronDir: "/custom-electron",
      join: fakeJoin,
    });

    assert.deepEqual(paths, [
      "/custom-resources/bbff-config.local.json",
      "/custom-resources/bbff-config.json",
      "/custom-electron/../bbff-config.local.json",
      "/custom-electron/../bbff-config.json",
    ]);
  });

  it("never throws and never returns empty strings when arguments are missing or malformed", () => {
    assert.deepEqual(bbffConfigPaths(), []);
    assert.deepEqual(bbffConfigPaths(/** @type {any} */ (null)), []);
    assert.deepEqual(bbffConfigPaths({}), []);
    assert.deepEqual(
      bbffConfigPaths({
        isPackaged: true,
        resourcesPath: "/resources",
        electronDir: "/app/electron",
        join: () => {
          throw new Error("join threw");
        },
      }),
      [],
    );
  });
});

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

describe("loadBbffConfig egressMode", () => {
  const load = (json) => loadBbffConfig({ paths: ["/c.json"], readFile: () => JSON.stringify(json) });

  it("passes a string egressMode through next to the Supabase settings", async () => {
    const config = await load({ supabaseUrl: "https://p.example.test", supabaseAnonKey: "k", egressMode: "internal" });
    assert.equal(config.egressMode, "internal");
    assert.equal(config.supabaseUrl, "https://p.example.test");
  });

  it("leaves egressMode out when it is missing or not a string", async () => {
    for (const egressMode of [undefined, 1, null, {}]) {
      const config = await load({ supabaseUrl: "https://p.example.test", egressMode });
      assert.equal("egressMode" in config, false);
    }
  });
});
