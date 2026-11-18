import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serviceConnectionLabels, serviceConnectionProposalSchema, type ServiceConnectionCandidate } from "@harness/types/service-connection";

import { HarnessExtensionsPreview } from "./harness-extensions-preview.js";

const originalUrl = process.env.HARNESS_SERVER_URL;
const originalToken = process.env.HARNESS_SERVER_TOKEN;
const stops: Array<() => void> = [];

afterEach(() => {
  while (stops.length) stops.pop()?.();
  for (const [key, value] of [["HARNESS_SERVER_URL", originalUrl], ["HARNESS_SERVER_TOKEN", originalToken]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const notion: ServiceConnectionCandidate = {
  source: "reviewed",
  catalogId: "notion",
  name: "Notion",
  connectionName: "notion",
  kind: "remote-oauth",
  reviewed: true,
  capabilities: "Search and read your Notion pages.",
  hosts: ["mcp.notion.com"],
  url: "https://mcp.notion.com/mcp",
};

/** A stand-in Harness server that records every request the tool makes. */
function fakeHarnessServer(candidates: ServiceConnectionCandidate[]) {
  const requests: Array<{ method: string; pathname: string; search: string; authorization: string | null }> = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requests.push({ method: request.method, pathname: url.pathname, search: url.search, authorization: request.headers.get("authorization") });
      return url.pathname === "/service-connections/resolve" ? Response.json({ candidates }) : Response.json({ message: "no" }, { status: 404 });
    },
  });
  stops.push(() => server.stop(true));
  process.env.HARNESS_SERVER_URL = `http://127.0.0.1:${server.port}`;
  process.env.HARNESS_SERVER_TOKEN = "test-token";
  return requests;
}

type Tool = { execute: (args: unknown, context?: unknown) => Promise<string> };
async function propose(args: unknown, context: unknown = { sessionID: "ses_src" }) {
  const plugin = await HarnessExtensionsPreview();
  const tools = plugin.tool as unknown as Record<string, Tool>;
  return JSON.parse(await tools.harness_connect_propose!.execute(args, context));
}

const gmail: ServiceConnectionCandidate = {
  source: "reviewed",
  catalogId: "gmail",
  name: "Gmail",
  connectionName: "gmail",
  kind: "browser-fallback",
  reviewed: true,
  capabilities: "Read and send mail in your signed-in Gmail.",
  hosts: ["mail.google.com"],
  siteUrl: "https://mail.google.com/",
};

describe("harness_connect_propose", () => {
  test("the note names exactly the buttons the card shows", async () => {
    fakeHarnessServer([gmail]);
    const browserNote = serviceConnectionProposalSchema.parse(await propose({ service: "gmail" })).note;
    expect(browserNote).toContain(serviceConnectionLabels.open("Gmail"));
    expect(browserNote).toContain(serviceConnectionLabels.signedIn);
    expect(browserNote).not.toContain(serviceConnectionLabels.connect);
    fakeHarnessServer([notion]);
    const oauthNote = serviceConnectionProposalSchema.parse(await propose({ service: "notion" })).note;
    expect(oauthNote).toContain(serviceConnectionLabels.connect);
    expect(oauthNote).not.toContain(serviceConnectionLabels.signedIn);
    fakeHarnessServer([gmail, notion]);
    const mixedNote = serviceConnectionProposalSchema.parse(await propose({ service: "mail" })).note;
    for (const label of [serviceConnectionLabels.open("Gmail"), serviceConnectionLabels.signedIn, serviceConnectionLabels.connect]) expect(mixedNote).toContain(label);
  });

  test("the labels are the literal button texts", () => {
    expect([serviceConnectionLabels.connect, serviceConnectionLabels.signedIn, serviceConnectionLabels.open("Gmail")]).toEqual(["Connect", "I'm signed in", "Open Gmail"]);
  });

  test("propose issues only GET resolve with the bearer and returns a parseable proposal", async () => {
    const requests = fakeHarnessServer([notion]);
    const result = await propose({ service: "notion" });
    expect(requests).toEqual([{ method: "GET", pathname: "/service-connections/resolve", search: "?service=notion", authorization: "Bearer test-token" }]);
    const proposal = serviceConnectionProposalSchema.parse(result);
    expect(proposal.candidates).toEqual([notion]);
    expect(proposal.sourceSessionId).toBe("ses_src");
    expect(proposal.proposalId).toMatch(/^scp_/);
    expect(proposal.note).toContain("Nothing is connected");
    expect(JSON.stringify(result)).not.toContain("test-token");
  });

  test("the scheduled agent is refused", async () => {
    const requests = fakeHarnessServer([notion]);
    const result = await propose({ service: "notion" }, { sessionID: "ses_run", agent: "harness-scheduled" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("scheduled run");
    expect(requests).toEqual([]);
  });

  test("no extensions plugin source references a write to /service-connections", async () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const sources = (await readdir(dir)).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    const references: string[] = [];
    for (const name of sources) {
      const text = await readFile(join(dir, name), "utf8");
      for (const match of text.matchAll(/\/service-connections[^"'`\s)?]*/g)) references.push(`${name}: ${match[0]}`);
      expect(text).not.toMatch(/postJson\(\s*["'`]\/service-connections/);
    }
    expect(references).toEqual(["harness-extensions-preview.ts: /service-connections/resolve"]);
  });
});
