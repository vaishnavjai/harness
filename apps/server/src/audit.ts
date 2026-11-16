import { dirname, join } from "node:path";
import { appendFile, readFile } from "node:fs/promises";
import { createAuditLogger, type AuditLogger } from "@harness/audit";
import { harnessAuditLogPath, harnessServerDataDir } from "@harness/paths";
import type { AuditEntry } from "./types.js";
import { ensureDir, exists } from "./utils.js";

function resolveHarnessDataDir(): string {
  return harnessServerDataDir();
}

export function auditLogPath(workspaceId: string): string {
  return join(resolveHarnessDataDir(), "audit", `${workspaceId}.jsonl`);
}

export function legacyAuditLogPath(workspaceRoot: string): string {
  return join(workspaceRoot, ".opencode", "harness", "audit.jsonl");
}

async function resolveReadableAuditPath(workspaceRoot: string, workspaceId: string): Promise<string | null> {
  const primary = auditLogPath(workspaceId);
  if (await exists(primary)) return primary;
  const legacy = legacyAuditLogPath(workspaceRoot);
  if (await exists(legacy)) return legacy;
  return null;
}

let globalAudit: AuditLogger | null = null;

/** The chained, machine-wide audit log (~/.config/harness/audit.log). */
export function resetGlobalAuditForTesting(): void {
  globalAudit = null;
}

/** Resolves once every record queued so far is on disk. */
export function flushGlobalAudit(): Promise<void> {
  return globalAudit?.flush() ?? Promise.resolve();
}

function globalAuditLog(): AuditLogger {
  globalAudit ??= createAuditLogger({
    filePath: harnessAuditLogPath(),
    source: "server",
    onError: (error) => console.warn("[harness-server] could not write the audit log:", error),
  });
  return globalAudit;
}

/** Record a machine-wide event that belongs to no workspace. */
export function recordGlobalAudit(input: {
  kind: string;
  actor: "user" | "harness";
  subject?: string;
  detail?: Record<string, string | number | boolean | null>;
}): void {
  globalAuditLog().record({ kind: input.kind, actor: input.actor, subject: input.subject, detail: input.detail ?? {} });
}

export async function recordAudit(workspaceRoot: string, entry: AuditEntry): Promise<void> {
  globalAuditLog().record({
    kind: `server.${entry.action}`,
    actor: entry.actor.type === "host" ? "user" : "harness",
    subject: entry.target,
    detail: {
      workspace: entry.workspaceId || null,
      summary: entry.summary,
      client: entry.actor.clientId ?? null,
      tokenHash: entry.actor.tokenHash ?? null,
    },
  });
  const workspaceId = entry.workspaceId?.trim();
  if (!workspaceId) {
    const path = legacyAuditLogPath(workspaceRoot);
    await ensureDir(dirname(path));
    await appendFile(path, JSON.stringify(entry) + "\n", "utf8");
    return;
  }

  const path = auditLogPath(workspaceId);
  await ensureDir(dirname(path));
  await appendFile(path, JSON.stringify(entry) + "\n", "utf8");
}

export async function readLastAudit(workspaceRoot: string, workspaceId: string): Promise<AuditEntry | null> {
  const path = await resolveReadableAuditPath(workspaceRoot, workspaceId);
  if (!path) return null;
  const content = await readFile(path, "utf8");
  const lines = content.trim().split("\n");
  const last = lines[lines.length - 1];
  if (!last) return null;
  try {
    return JSON.parse(last) as AuditEntry;
  } catch {
    return null;
  }
}

export async function readAuditEntries(
  workspaceRoot: string,
  workspaceId: string,
  limit = 50,
): Promise<AuditEntry[]> {
  const path = await resolveReadableAuditPath(workspaceRoot, workspaceId);
  if (!path) return [];
  const content = await readFile(path, "utf8");
  const rawLines = content.trim().split("\n").filter(Boolean);
  if (!rawLines.length) return [];
  const slice = rawLines.slice(-Math.max(1, limit));
  const entries: AuditEntry[] = [];
  for (let i = slice.length - 1; i >= 0; i -= 1) {
    try {
      entries.push(JSON.parse(slice[i]) as AuditEntry);
    } catch {
      // ignore malformed entry
    }
  }
  return entries;
}
