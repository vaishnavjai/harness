import { describe, expect, test } from "bun:test";
import { HarnessCapabilitiesKnowledge } from "./harness-capabilities-knowledge.js";

describe("Harness capabilities knowledge plugin", () => {
  test("injects Connect routing without docs tools or endpoint detail", async () => {
    const plugin = await HarnessCapabilitiesKnowledge();
    const output = { system: [] };

    await plugin["experimental.chat.system.transform"]({}, output);

    const knowledge = output.system.join("\n");
    expect(knowledge).toContain("call harness_connect_propose");
    expect(knowledge).not.toContain("harness_docs_");
    expect(knowledge).not.toContain("api.harness.invalid");
    expect(knowledge).not.toContain("packages/docs/");
    expect(knowledge).not.toContain("cursor://anysphere.cursor-mcp/oauth/callback");
    expect(knowledge).not.toContain("RFC9728 discovery");
    expect(knowledge).not.toContain("JWTs signed and validated with EdDSA");
    expect(knowledge).not.toContain("30-day inactivity window");
    expect(knowledge).not.toContain("codex mcp login harness");
    expect(knowledge).not.toContain("Access tokens are opaque");
    expect(knowledge).not.toContain("https://api.harness.invalid/mcp`");
    expect(knowledge).not.toContain("harness-ui-mcp");
    expect(knowledge).not.toContain("harness_extensions_export");
  });

  test("states each rule once and never describes removed or duplicated guidance", async () => {
    const plugin = await HarnessCapabilitiesKnowledge();
    const output = { system: [] };

    await plugin["experimental.chat.system.transform"]({}, output);

    const knowledge = output.system.join("\n");
    // Den removed the Memory Bank; cross-chat memory is session history only,
    // read through session.search/session.read without navigating the user.
    expect(knowledge).not.toContain("Memory Bank");
    expect(knowledge).toContain("## Other sessions");
    expect(knowledge).toContain("use the session affordances described under BBFF app context");
    expect(knowledge).not.toContain("session.search then session.read");
    expect(knowledge).not.toContain("open the matching session");
    // Owned elsewhere: Connect tool mechanics (base prompt), readiness and
    // sign-in direction (runtime steering), skill-authoring mode (steering),
    // browser and app-control mechanics (extensions plugin), and the
    // Automation listing's read-live rule (catalog section).
    expect(knowledge).not.toContain("harness-cloud_search_capabilities");
    expect(knowledge).not.toContain("require the user to sign in to Harness first");
    expect(knowledge).not.toContain("source of truth for whether Cloud execution tools");
    expect(knowledge).not.toContain("retrieve the listed remote `create-skill` skill");
    expect(knowledge).not.toContain("NOT browser tools");
    expect(knowledge).not.toContain("Only report schedules, status, next runs, or results from an actual capability call");
    expect(knowledge).not.toContain("Important docs to know");
    expect(knowledge).toContain("Create them as the `Skill creation:` instruction in this prompt directs.");
    expect(knowledge).toContain("use the user's time zone stated in this prompt");
    expect(knowledge).toContain("Deactivation stops future runs but does not cancel a run already in progress.");
  });

  test("extends the engine system entry instead of adding a second system message", async () => {
    const plugin = await HarnessCapabilitiesKnowledge();
    const output = { system: ["engine header"] };

    await plugin["experimental.chat.system.transform"]({}, output);

    expect(output.system).toHaveLength(1);
    expect(output.system[0].startsWith("engine header\n\nYou are running inside BBFF.")).toBe(true);
  });
});
