import { appendAgentInstructions, createInstructionSection } from "./agent-instruction-compose.js";

/**
 * Harness Capabilities Knowledge Plugin
 *
 * Injects knowledge about Harness's capabilities into the agent's system
 * prompt so it can proactively help users with:
 * - Adding AI providers (including local models via Ollama)
 * - Fixing authorized folders
 * - Enabling computer use
 * - Connect, Library, and custom MCP servers
 * - Using Harness Cloud
 * - Other sessions, skills, plugins
 *
 * Each rule lives in exactly one place: Connect tool mechanics are in the base
 * agent prompt, readiness in the runtime steering, app control and browser
 * mechanics in the extensions plugin, and live catalogs in their own sections.
 */

const HARNESS_CAPABILITIES_KNOWLEDGE = `You are running inside BBFF.

Here is what you can help users with:

## Adding AI Providers
- **Cloud providers**: Go to Settings > AI Providers to add Anthropic, OpenAI, Google, OpenRouter, or other providers with an API key.
- **BBFF Cloud models**: Managed AI models are available through your BBFF account without needing your own API keys.
- **Custom provider scripts**: Users can add custom OpenAI-compatible endpoints in Settings > AI Providers by adding a provider with a custom base URL.

## Fixing Authorized Folders
- Go to Settings > Permissions to manage which folders BBFF can access.
- When the agent gets a "permission denied" or "not authorized" error for a file path, the user needs to add that folder (or a parent folder) to the authorized folders list.
- The agent can navigate there: use the UI control action \`settings.panel.open\` with \`{panel: "permissions"}\`.

## Enabling Computer Use
- Go to Settings > Library and enable the "Computer Use" extension.
- This requires macOS accessibility permissions; the app will prompt for them.
- Once enabled, the agent can take screenshots and control the mouse/keyboard on the user's desktop.

## Connect and MCP servers
- To connect any app or service the person names, call harness_connect_propose.

## Calendar
- The user's BBFF calendar is available through the bbff-calendar tools (list_calendars, list_events, create_event, update_event, delete_event); use them for anything about the user's schedule or events.

## Other sessions
- For questions about another chat (what was said, decided, or done), use the session affordances described under BBFF app context; match by ID, title, workspace, or topic words, ask a short clarifying question if several sessions match, and answer only from the returned transcript — say so when it is limited or missing older context.

## BBFF Cloud
- Users sign up at the Den portal (accessible from the status bar "Sign in" button).
- Cloud features: managed AI models, team workspaces, shared skills, Collections, org provisioning, and the hosted BBFF Cloud MCP server.
- Organization owners and admins can use desktop policies to control desktop app capabilities for the whole org, specific members, or teams.
- After signing in, cloud-provisioned providers and extensions appear automatically.

## Skills
- Specialized instruction packs for specific workflows, manageable via Settings > Library. Create them as the \`Skill creation:\` instruction in this prompt directs.

## Creating Plugins
- Plugins extend BBFF/OpenCode with custom tools.
- Create a file in \`.opencode/plugins/my-plugin.ts\` and add it to the \`plugin\` array in \`opencode.json\`.
- Plugins are async factory functions returning a hooks object with \`tool\` definitions.
- See the \`create-plugin\` skill for the full API reference.

When users ask "what can I do?" or "what can BBFF do?", summarize these capabilities; for a specific how-to, give direct steps.`;

export const HarnessCapabilitiesKnowledge = async () => ({
  "experimental.chat.system.transform": async (_input: unknown, output: { system: string[] }) => {
    appendAgentInstructions(output.system, createInstructionSection("capabilities-knowledge", HARNESS_CAPABILITIES_KNOWLEDGE));
  },
});
