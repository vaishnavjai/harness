export type AdvancedSettingsSection = {
  id: string;
  title: string;
  keywords: string[];
};

export const ADVANCED_SETTINGS_SECTIONS: AdvancedSettingsSection[] = [
  { id: "organization-server", title: "Organization server", keywords: ["den", "control plane", "server url", "reset server"] },
  { id: "runtime", title: "Runtime", keywords: ["opencode engine", "harness server", "connection status"] },
  { id: "agent-access", title: "Agent access diagnostics", keywords: ["cloud mcp", "health", "tools", "connections"] },
  { id: "config-sources", title: "OpenCode config sources", keywords: ["runtime db", "injected config", "project config", "global config"] },
  { id: "workspace-run-mode", title: "Workspace run mode", keywords: ["approvals", "permissions", "keep going", "feature flag"] },
  { id: "developer", title: "Developer", keywords: ["developer mode", "debug", "deep link"] },
];

export function getAdvancedSettingsSections(isBbff: boolean): AdvancedSettingsSection[] {
  if (isBbff) {
    return ADVANCED_SETTINGS_SECTIONS.filter(
      (section) => section.id !== "organization-server" && section.id !== "agent-access",
    );
  }
  return ADVANCED_SETTINGS_SECTIONS;
}
