import { legacyExecutionPermissions } from "./managed-policy-rules.js";
import { materializeLegacyFastProviders } from "@harness/types/cloud-model-fast";
import { buildRiskConfigPermissions } from "./tool-risk.js";
/**
 * Runtime OpenCode configuration injected via a server-managed config file
 * passed to the engine as OPENCODE_CONFIG.
 *
 * This is the single source of truth for the harness agent definition,
 * plugins, and any other config that should be injected at runtime rather
 * than written to the user's own config files. Both cli.ts and embedded.ts
 * use this.
 *
 * The engine re-reads the OPENCODE_CONFIG file from disk on every instance
 * rebuild (e.g. /instance/dispose), so the file is synchronized on every
 * runtime-DB write — unlike the previous OPENCODE_CONFIG_CONTENT env var,
 * which was frozen at spawn and reverted MCP state on each dispose.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  harnessExtensionsPreviewPluginPath,
  harnessCapabilitiesKnowledgePluginPath,
  harnessAnthropicAdaptiveThinkingPluginPath,
  harnessAnthropicToolSchemaPluginPath,
  harnessTitleRecoveryPluginPath,
  harnessAuditPluginPath,
  harnessProviderKeysPluginPath,
  harnessMemoryPluginPath,
  harnessShellEnvPluginPath,
  harnessGatewayQuotaPluginPath,
  harnessGatewayAuthPluginPath,
  harnessOfficeAttachmentsPluginPath,
  harnessSpreadsheetsPluginPath,
  harnessChromeDevtoolsPluginPath,
  harnessPdfAttachmentsPluginPath,
} from "./harness-extensions-plugin-path.js";
import type { ServerConfig } from "./types.js";
import { runtimeStorageDir } from "./runtime-db.js";
import {
  onRuntimeOpencodeConfigWrite,
  isEngineGlobalRuntimeConfigId,
  readGlobalRuntimeOpencodeConfig,
  runtimeDisabledProviderList,
  runtimeMcpMap,
  runtimeProviderMap,
  runtimePluginList,
  type RuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import { CONNECT_MCP_SERVER_NAME_PREFIX } from "./connect-mcp-server-catalog.js";
import { HARNESS_AGENT_PROMPT } from "./harness-agent-prompt.js";
import { BBFF_PROVIDER_ID } from "./gateway-session.js";
import { bbffMcpToken } from "./bbff-mcp-gateway.js";
import { serverOrigin } from "./local-managed-mcp.js";

/** Model calls an unattended scheduled run may take before the engine forces a final answer. */
const SCHEDULED_AGENT_STEPS = 50;
const HOSTED_ZEN_PROVIDER_ID = "opencode";

export function parseGatewayBaseUrl(urlStr: string | undefined): string | null {
  if (typeof urlStr !== "string") return null;
  const trimmed = urlStr.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol === "https:") {
      // https allowed
    } else if (url.protocol === "http:") {
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      if (hostname !== "127.0.0.1" && hostname !== "localhost" && hostname !== "::1") {
        return null;
      }
    } else {
      return null;
    }
    return trimmed.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export async function buildHarnessRuntimeConfigObject(
  config?: ServerConfig,
): Promise<Record<string, unknown>> {
  // Workspace-independent by design: the injected engine config file is
  // rendered from the ENGINE_GLOBAL runtime row plus static built-ins only,
  // so workspace activation rewrites identical bytes and never varies the
  // engine-pool fingerprint. Per-workspace MCPs reach the engine through the
  // dynamic push path instead.
  const runtimeConfig = config ? await readGlobalRuntimeOpencodeConfig(config) : {};
  return buildHarnessRuntimeConfigObjectFromSnapshot(runtimeConfig, config);
}

export function buildHarnessRuntimeConfigObjectFromSnapshot(
  runtimeConfig: RuntimeOpencodeConfig,
  serverConfig?: ServerConfig,
): Record<string, unknown> {
  const gatewayBaseUrl = parseGatewayBaseUrl(process.env.HARNESS_GATEWAY_BASE_URL);
  // OpenCode Zen is a hosted model service nobody configured; model traffic
  // goes only to providers the person set up themselves.
  let disabledProviders = [...new Set([...runtimeDisabledProviderList(runtimeConfig), HOSTED_ZEN_PROVIDER_ID])];
  if (gatewayBaseUrl) {
    disabledProviders = disabledProviders.filter((id) => id !== BBFF_PROVIDER_ID);
  }
  const permissions = legacyExecutionPermissions(undefined);
  const engineConfig = runtimeConfig;
  const provider = materializeLegacyFastProviders(runtimeProviderMap(runtimeConfig));
  if (gatewayBaseUrl) {
    const existing = isRecord(provider[BBFF_PROVIDER_ID]) ? (provider[BBFF_PROVIDER_ID] as Record<string, unknown>) : {};
    const existingOptions = isRecord(existing.options) ? (existing.options as Record<string, unknown>) : {};
    provider[BBFF_PROVIDER_ID] = {
      ...existing,
      npm: "@ai-sdk/openai-compatible",
      name: "BBFF",
      options: {
        ...existingOptions,
        baseURL: gatewayBaseUrl,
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
    };
  }
  const riskConfigPermissions = buildRiskConfigPermissions();

  const mergedTopLevelBash = {
    ...(isRecord(engineConfig.permission) && isRecord((engineConfig.permission as Record<string, unknown>).bash)
      ? ((engineConfig.permission as Record<string, unknown>).bash as Record<string, unknown>)
      : {}),
    ...(permissions.bash ?? {}),
    ...(riskConfigPermissions.bash as Record<string, unknown>),
  };

  const topLevelPermission = {
    ...(isRecord(engineConfig.permission) ? engineConfig.permission : {}),
    ...permissions,
    ...riskConfigPermissions,
    bash: mergedTopLevelBash,
  };

  const mergedHarnessBash = {
    ...(permissions.bash ?? {}),
    ...(riskConfigPermissions.bash as Record<string, unknown>),
  };

  const harnessPermission = {
    ...permissions,
    ...riskConfigPermissions,
    bash: mergedHarnessBash,
    skill: {
      // Harness supplies its own current skill routing and no longer
      // supports these engine or legacy workspace skills.
      "customize-opencode": "deny",
      "get-started": "deny",
      "command-creator": "deny",
      "agent-creator": "deny",
      "plugin-creator": "deny",
    },
  };

  const harnessAgent = {
    description: "Harness default agent",
    mode: "primary",
    temperature: 0.2,
    prompt: HARNESS_AGENT_PROMPT,
    permission: harnessPermission,
  };

  return {
    ...engineConfig,
    // Never phone home: no self-update and no public session share links.
    autoupdate: false,
    share: "disabled",
    permission: topLevelPermission,
    default_agent: runtimeConfig.default_agent ?? "harness",
    agent: {
      harness: harnessAgent,
      // Unattended scheduled runs: capped steps, and no tool that would wait for a person.
      "harness-scheduled": {
        ...harnessAgent,
        description: "Runs scheduled tasks",
        hidden: true,
        steps: SCHEDULED_AGENT_STEPS,
        tools: { question: false, harness_schedule_propose: false },
        permission: { ...harnessPermission, question: "deny", harness_schedule_propose: "deny" },
      },
    },
    plugin: [
      // First, so every tool call is on record before other plugins act on it.
      harnessAuditPluginPath(),
      // Encrypted provider keys reach the engine in memory, never via auth.json.
      harnessProviderKeysPluginPath(),
      // Long-term memory tools, reaching the local memory engine via the server.
      harnessMemoryPluginPath(),
      // Harness's own credentials never reach a shell the agent starts.
      harnessShellEnvPluginPath(),
      harnessChromeDevtoolsPluginPath(),
      // Registration order is prompt order: the knowledge plugin appends the
      // operating rules first, then the extensions plugin adds app-control
      // mechanics, live Connect steering, and the remote skill and Automation
      // catalogs, so rules precede state and state precedes data.
      harnessCapabilitiesKnowledgePluginPath(),
      harnessExtensionsPreviewPluginPath(),
      harnessOfficeAttachmentsPluginPath(),
      harnessSpreadsheetsPluginPath(),
      harnessPdfAttachmentsPluginPath(),
      harnessAnthropicAdaptiveThinkingPluginPath(),
      harnessAnthropicToolSchemaPluginPath(),
      harnessTitleRecoveryPluginPath(),
      harnessGatewayQuotaPluginPath(),
      harnessGatewayAuthPluginPath(),
      ...runtimePluginList(runtimeConfig),
    ],
    disabled_providers: disabledProviders,
    mcp: {
      ...Object.fromEntries(Object.entries(runtimeMcpMap(runtimeConfig))
        .filter(([name]) => !name.startsWith(CONNECT_MCP_SERVER_NAME_PREFIX))),
      // Computed here, never stored: the engine reaches BBFF calendar through the local forwarder.
      ...(gatewayBaseUrl && serverConfig
        ? {
            "bbff-calendar": {
              type: "remote",
              url: `${serverOrigin(serverConfig)}/mcp/bbff/calendar`,
              headers: { Authorization: `Bearer ${bbffMcpToken(serverConfig, "calendar")}` },
              oauth: false,
              enabled: true,
            },
          }
        : {}),
    },
    ...(Object.keys(provider).length ? { provider } : {}),
    ...(gatewayBaseUrl
      ? {
          model: typeof (runtimeConfig as Record<string, unknown>).model === "string"
            ? ((runtimeConfig as Record<string, unknown>).model as string)
            : "bbff/google/gemini-3.8-flash",
          small_model: typeof (runtimeConfig as Record<string, unknown>).small_model === "string"
            ? ((runtimeConfig as Record<string, unknown>).small_model as string)
            : "bbff/google/gemini-3.8-flash",
        }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJsonValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stableJsonValue(value[key])]),
  );
}

function stableStringify(value: unknown): string {
  return JSON.stringify(stableJsonValue(value));
}

export async function buildHarnessRuntimeConfig(config?: ServerConfig): Promise<string> {
  return stableStringify(await buildHarnessRuntimeConfigObject(config));
}

export function harnessRuntimeConfigFilePath(config: ServerConfig): string {
  return join(runtimeStorageDir(config), "runtime-opencode-config.json");
}

// Serialize file writes per path so a slow older write can never land after
// (and clobber) a newer one. Content is built inside the queued job so each
// job reads the latest runtime-DB state.
export interface HarnessRuntimeConfigWriteResult {
  path: string;
  changed: boolean;
}

const fileWriteQueue = new Map<string, Promise<HarnessRuntimeConfigWriteResult>>();

/**
 * Rebuild the engine-visible runtime config file from the runtime DB.
 * Atomic (temp file + rename) so the engine never reads a partial file
 * mid-dispose.
 */
export async function writeHarnessRuntimeConfigFile(
  config: ServerConfig,
): Promise<HarnessRuntimeConfigWriteResult> {
  const path = harnessRuntimeConfigFilePath(config);
  const job = async () => {
    const content = await buildHarnessRuntimeConfig(config);
    const current = await readFile(path, "utf8").catch(() => undefined);
    if (current === content) return { path, changed: false };
    await mkdir(runtimeStorageDir(config), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, content, "utf8");
    await rename(tmp, path);
    return { path, changed: true };
  };
  const previous = fileWriteQueue.get(path) ?? Promise.resolve();
  const next = previous.then(job, job);
  fileWriteQueue.set(path, next);
  return await next;
}

/**
 * Keep the runtime config file in sync with the runtime DB so every engine
 * instance rebuild reads fresh state instead of a spawn-time snapshot.
 * Returns an unsubscribe function.
 */
export function keepHarnessRuntimeConfigFileFresh(config: ServerConfig): () => void {
  return onRuntimeOpencodeConfigWrite((writeConfig, writtenWorkspaceId) => {
    if (!isEngineGlobalRuntimeConfigId(writtenWorkspaceId)) return;
    void writeHarnessRuntimeConfigFile(writeConfig).catch(() => undefined);
  });
}
