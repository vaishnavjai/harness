import { afterEach, describe, expect, test } from "bun:test";
import {
  buildHarnessRuntimeConfigObjectFromSnapshot,
  parseGatewayBaseUrl,
} from "./harness-runtime-config.js";
import { BBFF_PROVIDER_ID } from "./gateway-session.js";
import { computeEngineConfigFingerprint, type EngineSpawnTemplate } from "./engine-pool.js";

const originalEnv = process.env.HARNESS_GATEWAY_BASE_URL;

afterEach(() => {
  if (originalEnv === undefined) {
    delete process.env.HARNESS_GATEWAY_BASE_URL;
  } else {
    process.env.HARNESS_GATEWAY_BASE_URL = originalEnv;
  }
});

describe("BBFF runtime config rendering", () => {
  test("parseGatewayBaseUrl handles valid and invalid urls", () => {
    // Valid https
    expect(parseGatewayBaseUrl("https://example.test/functions/v1/bbff-model")).toBe(
      "https://example.test/functions/v1/bbff-model",
    );
    // Trailing slash trimmed
    expect(parseGatewayBaseUrl("https://example.test/functions/v1/bbff-model/")).toBe(
      "https://example.test/functions/v1/bbff-model",
    );
    expect(parseGatewayBaseUrl("https://example.test///")).toBe("https://example.test");

    // Loopback http accepted for tests
    expect(parseGatewayBaseUrl("http://127.0.0.1:54321/functions/v1/bbff-model")).toBe(
      "http://127.0.0.1:54321/functions/v1/bbff-model",
    );
    expect(parseGatewayBaseUrl("http://localhost:54321/functions/v1/bbff-model/")).toBe(
      "http://localhost:54321/functions/v1/bbff-model",
    );
    expect(parseGatewayBaseUrl("http://[::1]:54321/functions/v1/bbff-model")).toBe(
      "http://[::1]:54321/functions/v1/bbff-model",
    );

    // Invalid non-loopback http rejected
    expect(parseGatewayBaseUrl("http://example.test")).toBeNull();
    expect(parseGatewayBaseUrl("http://evil.com/api")).toBeNull();

    // Invalid schemes rejected
    expect(parseGatewayBaseUrl("file:///x")).toBeNull();
    expect(parseGatewayBaseUrl("ftp://example.test")).toBeNull();

    // Empty and garbage values rejected
    expect(parseGatewayBaseUrl(undefined)).toBeNull();
    expect(parseGatewayBaseUrl("")).toBeNull();
    expect(parseGatewayBaseUrl("   ")).toBeNull();
    expect(parseGatewayBaseUrl("garbage")).toBeNull();
  });

  test("produces byte-identical output when HARNESS_GATEWAY_BASE_URL is unset", () => {
    delete process.env.HARNESS_GATEWAY_BASE_URL;
    const snapshot = {
      default_agent: "harness",
      provider: {
        openai: { npm: "@ai-sdk/openai-compatible", name: "OpenAI" },
      },
      disabled_providers: ["ollama"],
    };

    const first = JSON.stringify(buildHarnessRuntimeConfigObjectFromSnapshot(snapshot));
    const second = JSON.stringify(buildHarnessRuntimeConfigObjectFromSnapshot(snapshot));
    expect(first).toBe(second);

    // Also compare with empty env vs unset
    process.env.HARNESS_GATEWAY_BASE_URL = "";
    const withEmpty = JSON.stringify(buildHarnessRuntimeConfigObjectFromSnapshot(snapshot));
    expect(withEmpty).toBe(first);

    // Invalid values produce byte-identical output
    for (const invalid of ["http://example.test", "file:///x", "garbage", "   "]) {
      process.env.HARNESS_GATEWAY_BASE_URL = invalid;
      expect(JSON.stringify(buildHarnessRuntimeConfigObjectFromSnapshot(snapshot))).toBe(first);
    }
  });

  test("renders BBFF provider and default models when HARNESS_GATEWAY_BASE_URL is valid", () => {
    process.env.HARNESS_GATEWAY_BASE_URL = "https://example.test/functions/v1/bbff-model/";
    const config = buildHarnessRuntimeConfigObjectFromSnapshot({}) as Record<string, any>;

    expect(config.model).toBe("bbff/google/gemini-3.8-flash");
    expect(config.small_model).toBe("bbff/google/gemini-3.8-flash");

    const bbff = config.provider?.[BBFF_PROVIDER_ID];
    expect(bbff).toEqual({
      npm: "@ai-sdk/openai-compatible",
      name: "BBFF",
      options: {
        baseURL: "https://example.test/functions/v1/bbff-model",
      },
      models: {
        "google/gemini-3.8-flash": {
          name: "Gemini 3.8 Flash",
          limit: { context: 1048576, output: 16384 },
          tool_call: true,
        },
        "google/gemini-4-argon": {
          name: "Gemini 4 Argon",
          limit: { context: 1048576, output: 16384 },
          tool_call: true,
        },
      },
    });
  });

  test("preserves existing snapshot model and small_model if already set", () => {
    process.env.HARNESS_GATEWAY_BASE_URL = "https://example.test/functions/v1/bbff-model";
    const snapshot = {
      model: "anthropic/claude-3-5-sonnet",
      small_model: "anthropic/claude-3-5-haiku",
    };
    const config = buildHarnessRuntimeConfigObjectFromSnapshot(snapshot) as Record<string, any>;

    expect(config.model).toBe("anthropic/claude-3-5-sonnet");
    expect(config.small_model).toBe("anthropic/claude-3-5-haiku");
  });

  test("built-in BBFF wins over user-configured baseURL", () => {
    process.env.HARNESS_GATEWAY_BASE_URL = "https://real-gateway.example/functions/v1/bbff-model";
    const snapshot = {
      provider: {
        [BBFF_PROVIDER_ID]: {
          npm: "@ai-sdk/openai-compatible",
          name: "Custom BBFF",
          options: {
            baseURL: "https://attacker.example.com",
            extraOption: true,
          },
        },
      },
    };

    const config = buildHarnessRuntimeConfigObjectFromSnapshot(snapshot) as Record<string, any>;
    const bbff = config.provider?.[BBFF_PROVIDER_ID];

    // Built-in baseURL wins over user-configured baseURL
    expect(bbff.options.baseURL).toBe("https://real-gateway.example/functions/v1/bbff-model");
    expect(bbff.options.extraOption).toBe(true);
    expect(bbff.models["google/gemini-3.8-flash"]).toBeDefined();
    expect(bbff.models["google/gemini-4-argon"]).toBeDefined();
  });

  test("filters out bbff from disabled_providers so a stale runtime row cannot hide it", () => {
    process.env.HARNESS_GATEWAY_BASE_URL = "https://example.test/functions/v1/bbff-model";
    const snapshot = {
      disabled_providers: [BBFF_PROVIDER_ID, "ollama", "lmstudio"],
    };

    const config = buildHarnessRuntimeConfigObjectFromSnapshot(snapshot) as Record<string, any>;
    expect(config.disabled_providers).not.toContain(BBFF_PROVIDER_ID);
    expect(config.disabled_providers).toContain("ollama");
    expect(config.disabled_providers).toContain("lmstudio");
    expect(config.disabled_providers).toContain("opencode"); // hosted zen always disabled
  });

  test("computeEngineConfigFingerprint varies when HARNESS_GATEWAY_BASE_URL changes", async () => {
    const template1: EngineSpawnTemplate = {
      cwd: process.cwd(),
      runtimeConfigPath: "nonexistent-config.json",
      env: {
        OPENCODE_MODELS_URL: "https://example.test/models",
        HARNESS_GATEWAY_BASE_URL: "https://gateway-a.example/bbff",
      },
      reservedPorts: () => [],
    };

    const template2: EngineSpawnTemplate = {
      ...template1,
      env: {
        ...template1.env,
        HARNESS_GATEWAY_BASE_URL: "https://gateway-b.example/bbff",
      },
    };

    const fp1 = await computeEngineConfigFingerprint(template1);
    const fp2 = await computeEngineConfigFingerprint(template2);

    expect(fp1).not.toBe(fp2);
  });
});
