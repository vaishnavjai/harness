import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, afterEach } from "bun:test";
import { isBbffManagedBuild } from "../src/app/lib/bbff-mode";
import { readShellConfig, ShellConfigProvider } from "../src/react-app/shell/shell-config";
import { BootStateProvider } from "../src/react-app/shell/boot-state";
import { resolveAccountMenuDisplay } from "../src/react-app/domains/session/sidebar/account-status-menu";
import { buildCommandPaletteCoreActions } from "../src/react-app/shell/command-palette";
import { DenReauthNotice } from "../src/react-app/domains/cloud/den-reauth-notice";
import { DenAuthProvider } from "../src/react-app/domains/cloud/den-auth-provider";
import { resolveWelcomeRouteRedirect } from "../src/react-app/shell/welcome-route";
import { WelcomePage } from "../src/react-app/domains/onboarding/welcome-page";
import {
  EnterpriseActivationGate,
} from "../src/react-app/domains/cloud/enterprise-activation-gate";
import { DesktopConfigProvider } from "../src/react-app/domains/cloud/desktop-config-provider";
import { PlatformProvider } from "../src/react-app/kernel/platform";
import { LocalProvider } from "../src/react-app/kernel/local-provider";
import { WorkspaceProvider } from "../src/react-app/shell/workspace-provider";
import {
  JoinOrganizationDialog,
  shouldShowJoinOrganizationDialog,
} from "../src/react-app/domains/cloud/join-organization-dialog";
import { resolveModelPickerEmptyState } from "../src/react-app/domains/session/modals/model-picker-modal";
import { GatewayConnectRow } from "../src/react-app/domains/settings/pages/ai-view";
import {
  resolveGatewayConnectProviders,
  connectGatewayProvider,
  GATEWAY_MEMBER_AUTH_REQUIRED_REASON,
} from "../src/react-app/domains/connections/provider-auth/cloud-provider-config";
import ProviderAuthModal, { resolveProviderAuthOrgPrompt } from "../src/react-app/domains/connections/provider-auth/provider-auth-modal";
import { SessionEmptyHero } from "../src/react-app/domains/session/chat/session-empty-hero";
import { DEFAULT_MODEL } from "../src/app/constants";
import { DashboardConnectionCard } from "../src/react-app/domains/dashboard/dashboard-connection-card";
import { shouldShowOpenInDenAction } from "../src/react-app/domains/settings/open-in-den";
import {
  LibraryInventory,
  LibraryEmptyState,
} from "../src/react-app/domains/settings/pages/mcp-view";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GatewayUsageSettingsView } from "../src/react-app/domains/cloud/gateway-usage-panel";
import {
  presentOpencodeSessionError,
  GATEWAY_AUTH_REQUIRED_TITLE,
  GATEWAY_AUTH_REQUIRED_ERROR_CODE,
} from "../src/react-app/domains/session/sync/session-error";
import {
  getAdvancedSettingsSections,
  ADVANCED_SETTINGS_SECTIONS,
} from "../src/react-app/domains/settings/advanced-sections";
import { AdvancedView } from "../src/react-app/domains/settings/pages/advanced-view";
import { CloudAccountView } from "../src/react-app/domains/settings/pages/cloud-account-view";
import { CloudSessionProvider } from "../src/react-app/domains/settings/cloud/cloud-session-provider";
import {
  BbffAuthContext,
  type BbffAuthContextValue,
} from "../src/react-app/domains/cloud/bbff-auth-provider";
import {
  getSettingsTabDescription,
  getCloudSettingsTabs,
  CLOUD_SETTINGS_TABS,
} from "../src/react-app/domains/settings/shell/settings-page";
import { buildCommandPaletteSettingsItems } from "../src/react-app/shell/command-palette-settings";
import { parseSettingsPath } from "../src/react-app/shell/settings-route";
import { GeneralSettingsView } from "../src/react-app/domains/settings/pages/general-view";
import { MemoryRouter } from "react-router";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot } from "react-dom/client";

const originalWindow = globalThis.window;

function stubDistribution(dist: {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  requireActivation?: boolean;
} | undefined) {
  const windowStub = {
    ...((originalWindow as object) || {}),
    __HARNESS_ELECTRON__: {
      meta: {
        distribution: dist
          ? {
              flavor: "enterprise",
              appName: "BBFF Desktop",
              appIdentifier: "com.vaishnavjai.bbff",
              protocolScheme: "bbff",
              requireSignin: true,
              requireActivation: dist.requireActivation ?? false,
              supabaseUrl: dist.supabaseUrl ?? "",
              supabaseAnonKey: dist.supabaseAnonKey ?? "",
            }
          : undefined,
      },
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
      clear: () => {},
      length: 0,
      key: () => null,
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    matchMedia: () => ({
      matches: false,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: windowStub,
  });
}

function stubWindowUndefined() {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: undefined,
  });
}

function restoreWindow() {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: originalWindow,
  });
}

describe("isBbffManagedBuild", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("returns true when distribution has configured Supabase credentials", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    expect(isBbffManagedBuild()).toBe(true);
  });

  test("returns false when distribution has empty strings", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    expect(isBbffManagedBuild()).toBe(false);
  });

  test("returns false when window is undefined", () => {
    stubWindowUndefined();
    expect(isBbffManagedBuild()).toBe(false);
  });
});

describe("Surface a: Top bar Cloud sign-in via shellConfig.cloudSignin", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("cloudSignin is false when isBbffManagedBuild is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const config = readShellConfig();
    expect(config.cloudSignin).toBe(false);
  });

  test("cloudSignin is true when isBbffManagedBuild is false", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const config = readShellConfig();
    expect(config.cloudSignin).toBe(true);
  });
});

describe("Surface b: Sidebar account status menu", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("hides Sign in to account and Den prompts when BBFF build", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const signedOut = resolveAccountMenuDisplay({
      isBbff: isBbffManagedBuild(),
      bbffUser: null,
      bbffSignedIn: false,
    });
    expect(signedOut.accountDetail).not.toContain("Sign in to account");
    expect(signedOut.showDenSignIn).toBe(false);
    expect(signedOut.showGatewayUsage).toBe(false);

    const signedIn = resolveAccountMenuDisplay({
      isBbff: isBbffManagedBuild(),
      bbffUser: { email: "test@example.com" },
      bbffSignedIn: true,
    });
    expect(signedIn.accountLabel).toBe("test@example.com");
    expect(signedIn.accountDetail).toBe("Signed in");
    expect(signedIn.showBbffSignOut).toBe(true);
    expect(signedIn.showDenSignIn).toBe(false);
    expect(signedIn.userEmail).toBe("test@example.com");
  });

  test("preserves Den sign-in and account detail when not a BBFF build", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const signedOut = resolveAccountMenuDisplay({
      isBbff: isBbffManagedBuild(),
      denUser: null,
      denSignedIn: false,
      restoringSession: false,
    });
    expect(signedOut.showDenSignIn).toBe(true);
    expect(signedOut.accountDetail).toBe("Sync with BBFF Cloud");

    const signedIn = resolveAccountMenuDisplay({
      isBbff: isBbffManagedBuild(),
      denUser: { name: "Den User", email: "den@example.test" },
      denSignedIn: true,
    });
    expect(signedIn.accountLabel).toBe("Den User");
    expect(signedIn.accountDetail).toBe("BBFF Cloud");
    expect(signedIn.showDenSignOut).toBe(true);
    expect(signedIn.showGatewayUsage).toBe(true);
  });
});

describe("Surface c: Command palette sign-in actions", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("omits Sign in to BBFF Cloud command when isBbffManagedBuild is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const actions = buildCommandPaletteCoreActions(
      {
        onClose: () => {},
        onOpenSettings: () => {},
      },
      isBbffManagedBuild(),
    );
    expect(actions.find((action) => action.id === "cloud.sign_in")).toBeUndefined();
  });

  test("includes Sign in to BBFF Cloud command when isBbffManagedBuild is false", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const actions = buildCommandPaletteCoreActions(
      {
        onClose: () => {},
        onOpenSettings: () => {},
      },
      isBbffManagedBuild(),
    );
    const cloudSignIn = actions.find((action) => action.id === "cloud.sign_in");
    expect(cloudSignIn).toBeDefined();
    expect(cloudSignIn?.title).toBe("Sign in to BBFF Cloud");
  });
});

describe("Surface d: DenReauthNotice", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("renders nothing when isBbffManagedBuild is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(DenReauthNotice, {
        onVerified: async () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toBe("");
  });

  test("renders reauth notice when isBbffManagedBuild is false", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const html = renderToStaticMarkup(
      React.createElement(
        DenAuthProvider,
        null,
        React.createElement(DenReauthNotice, {
          onVerified: async () => {},
          onCancel: () => {},
        }),
      ),
    );
    expect(html).toContain("Confirm your identity to share apps");
    expect(html).toContain("Verify in browser");
  });
});

describe("Surface e: WelcomeRoute redirect and WelcomePage entry points", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("resolves redirect to /session when isBbffManagedBuild is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const redirect = resolveWelcomeRouteRedirect({
      isBbff: isBbffManagedBuild(),
      hasCompletedOnboarding: false,
      isSignedInDen: false,
    });
    expect(redirect).toBe("/session");
  });

  test("does not force /session redirect when isBbffManagedBuild is false and not onboarded", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const redirect = resolveWelcomeRouteRedirect({
      isBbff: isBbffManagedBuild(),
      hasCompletedOnboarding: false,
      isSignedInDen: false,
    });
    expect(redirect).toBeNull();
  });

  test("hides Sign in to Cloud / team signin on WelcomePage when onTeamSignIn is undefined", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        BootStateProvider,
        null,
        React.createElement(
          ShellConfigProvider,
          null,
          React.createElement(WelcomePage, {
            onGetStarted: () => {},
            busy: false,
            error: null,
          }),
        ),
      ),
    );
    expect(html).not.toContain("welcome-team-signin");
    expect(html).not.toContain("Sign in to BBFF Cloud");
  });

  test("shows Sign in to Cloud / team signin on WelcomePage when onTeamSignIn is provided", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        BootStateProvider,
        null,
        React.createElement(
          ShellConfigProvider,
          null,
          React.createElement(WelcomePage, {
            onGetStarted: () => {},
            busy: false,
            error: null,
            onTeamSignIn: () => {},
          }),
        ),
      ),
    );
    expect(html).toContain("welcome-team-signin");
    expect(html).toContain("Sign in to BBFF Cloud");
  });
});

describe("Surface f: EnterpriseActivationGate", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("passes children straight through when isBbffManagedBuild is true even if requireActivation is set", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
      requireActivation: true,
    });
    const html = renderToStaticMarkup(
      React.createElement(
        EnterpriseActivationGate,
        null,
        React.createElement("div", { id: "child-content" }, "App Content"),
      ),
    );
    expect(html).toContain("App Content");
    expect(html).not.toContain("Harness Enterprise");
  });

  test("blocks children when isBbffManagedBuild is false and requireActivation is true", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
      requireActivation: true,
    });
    const html = renderToStaticMarkup(
      React.createElement(
        EnterpriseActivationGate,
        null,
        React.createElement("div", { id: "child-content" }, "App Content"),
      ),
    );
    expect(html).not.toContain("App Content");
    expect(html).toContain("Harness Enterprise");
  });
});

describe("Surface g: JoinOrganizationDialog", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("renders nothing when isBbffManagedBuild is true even if open", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(JoinOrganizationDialog, {
        open: true,
        onOpenChange: () => {},
        onConnected: () => {},
      }),
    );
    expect(html).toBe("");
  });

  test("shouldShowJoinOrganizationDialog is true when not BBFF and false when BBFF", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    expect(shouldShowJoinOrganizationDialog()).toBe(false);

    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    expect(shouldShowJoinOrganizationDialog()).toBe(true);
  });
});

describe("POL2 Surface a: Model Picker", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("resolveModelPickerEmptyState: hides organization models empty state and refresh action in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const state = resolveModelPickerEmptyState({
      providerGroupCount: 0,
      query: "",
      organizationModelsEmpty: true,
      restrictToCloud: false,
      organizationModelsSettingsUrl: "https://example.com/settings",
    });
    expect(state?.messageKey).toBe("models.no_models_available");
    expect(state?.showRefreshOrganizationModels).toBe(false);
    expect(state?.showOrganizationModelsSettings).toBe(false);
  });

  test("resolveModelPickerEmptyState: preserves organization models empty state when not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const state = resolveModelPickerEmptyState({
      providerGroupCount: 0,
      query: "",
      organizationModelsEmpty: true,
      restrictToCloud: false,
      organizationModelsSettingsUrl: "https://example.com/settings",
    });
    expect(state?.messageKey).toBe("models.organization_models_empty");
    expect(state?.showRefreshOrganizationModels).toBe(true);
    expect(state?.showOrganizationModelsSettings).toBe(true);
  });

  test("GatewayConnectRow: renders null in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(GatewayConnectRow, {
        provider: {
          cloudProviderId: "ipr_test",
          providerId: "ipr_test",
          name: "Test Provider",
          authUrl: null,
        },
        busy: false,
      }),
    );
    expect(html).toBe("");
  });

  test("GatewayConnectRow: renders Login button when not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const html = renderToStaticMarkup(
      React.createElement(GatewayConnectRow, {
        provider: {
          cloudProviderId: "ipr_test",
          providerId: "ipr_test",
          name: "Test Provider",
          authUrl: null,
        },
        busy: false,
        onConnect: () => {},
      }),
    );
    expect(html).toContain("Login");
    expect(html).toContain("Sign in to Test Provider to use it");
  });
});

describe("POL2 Surface b: Provider Auth", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("resolveGatewayConnectProviders: returns empty array in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const providers = resolveGatewayConnectProviders({
      test: {
        cloudProviderId: "test",
        providerId: "test",
        name: "Test",
        reason: GATEWAY_MEMBER_AUTH_REQUIRED_REASON,
      },
    });
    expect(providers).toEqual([]);
  });

  test("resolveGatewayConnectProviders: returns connect providers when not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const providers = resolveGatewayConnectProviders({
      test: {
        cloudProviderId: "test",
        providerId: "test",
        name: "Test",
        reason: GATEWAY_MEMBER_AUTH_REQUIRED_REASON,
      },
    });
    expect(providers.length).toBe(1);
    expect(providers[0].name).toBe("Test");
  });

  test("connectGatewayProvider: returns false immediately without starting OAuth in BBFF mode", async () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    let oauthStarted = false;
    const result = await connectGatewayProvider({
      provider: {
        cloudProviderId: "test",
        providerId: "test",
        name: "Test",
        authUrl: null,
      },
      startOAuth: async () => {
        oauthStarted = true;
        return { authorizationUrl: "https://example.com/oauth" };
      },
      signal: new AbortController().signal,
      openUrl: () => {},
      resync: async () => {},
      isConnected: () => false,
      wait: async () => {},
      attempts: 1,
    });
    expect(result).toBe(false);
    expect(oauthStarted).toBe(false);
  });

  test("resolveProviderAuthOrgPrompt: hides organization sign-in description in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    expect(resolveProviderAuthOrgPrompt()).toBeNull();
  });

  test("resolveProviderAuthOrgPrompt: shows organization sign-in description when not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    expect(resolveProviderAuthOrgPrompt()).toBe("Sign in to services or use providers managed by your organization.");
  });
});

describe("POL2 Surface c: Chat Empty Hero & Session Page", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("SessionEmptyHero: hides Harness Models prompt callout in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          DenAuthProvider,
          null,
          React.createElement(
            DesktopConfigProvider,
            null,
            React.createElement(
              PlatformProvider,
              { value: { openLink: () => {} } as any },
              React.createElement(
                LocalProvider,
                null,
                React.createElement(
                  WorkspaceProvider,
                  { client: null, selectedWorkspaceRoot: "/workspace" },
                  React.createElement(SessionEmptyHero, {
                    providerCount: 1,
                    onRunTask: () => {},
                    composer: {
                      selectedModel: { providerID: DEFAULT_MODEL.providerID, modelID: DEFAULT_MODEL.modelID },
                      harnessModelsEntitled: false,
                    } as any,
                  }),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    expect(html).not.toContain("harness-models-hint");
    expect(html).not.toContain("Get frontier models with no API keys");
  });
});

describe("POL2 Surface d: MCP View & Dashboard", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("DashboardConnectionCard: renders null in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(DashboardConnectionCard, {
        toolName: "test-tool",
        toolCallId: "call-1",
        output: {},
        onConnected: () => {},
      }),
    );
    expect(html).toBe("");
  });

  test("shouldShowOpenInDenAction: returns false in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    expect(shouldShowOpenInDenAction("https://den.example.com", true, { id: "org-mcp:test" })).toBe(false);
  });

  test("shouldShowOpenInDenAction: returns true when not BBFF and has cloud session", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    expect(shouldShowOpenInDenAction("https://den.example.com", true, { id: "org-mcp:test" })).toBe(true);
  });
});

describe("POL2 Surface e: Extensions / Library Banners & Locked Sections", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("LibraryInventory: hides sign-up banner and locked sections in BBFF mode even when signedOut is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(LibraryInventory, {
        rows: [],
        loading: false,
        layout: "grid",
        filter: "all",
        signedOut: true,
      }),
    );
    expect(html).not.toContain("library-sign-up-banner");
    expect(html).not.toContain("Sign in to BBFF Cloud");
    expect(html).not.toContain("data-library-section=\"locked\"");
    expect(html).not.toContain("Sign in to use");
  });

  test("LibraryInventory: shows sign-up banner and locked section when signedOut is true and not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const html = renderToStaticMarkup(
      React.createElement(LibraryInventory, {
        rows: [],
        loading: false,
        layout: "grid",
        filter: "all",
        signedOut: true,
      }),
    );
    expect(html).toContain("library-sign-up-banner");
    expect(html).toContain("data-library-section=\"locked\"");
  });

  test("LibraryEmptyState: hides Open Account / Sign in button in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(LibraryEmptyState, {
        filter: "connection",
        searching: false,
        onClearSearch: () => {},
        onOpenCloudAccount: () => {},
      }),
    );
    expect(html).not.toContain("Sign in from Account");
  });

  test("LibraryEmptyState: shows Open Account / Sign in button when not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const html = renderToStaticMarkup(
      React.createElement(LibraryEmptyState, {
        filter: "connection",
        searching: false,
        onClearSearch: () => {},
        onOpenCloudAccount: () => {},
      }),
    );
    expect(html).toContain("Open Cloud account");
  });
});

describe("POL2 Surface f: GatewayUsageSettingsView", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("GatewayUsageSettingsView: renders nothing when signed out in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          DenAuthProvider,
          null,
          React.createElement(GatewayUsageSettingsView, {
            onOpenAccount: () => {},
          }),
        ),
      ),
    );
    expect(html).not.toContain("Sign in to BBFF Cloud to see your usage limits.");
    expect(html).not.toContain("Open Account");
    expect(html).toBe("");
  });

  test("GatewayUsageSettingsView: renders signed-out prompt when not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const queryClient = new QueryClient();
    const html = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          DenAuthProvider,
          null,
          React.createElement(GatewayUsageSettingsView, {
            onOpenAccount: () => {},
          }),
        ),
      ),
    );
    expect(html).toContain("Sign in to BBFF Cloud to see your usage limits.");
    expect(html).toContain("Open Account");
  });
});

describe("POL2 Surface g: Session Error (Read-Only Inspection)", () => {
  test("presentOpencodeSessionError preserves gateway-auth-required title and null connectUrl", () => {
    const error = {
      message: JSON.stringify({
        error: {
          code: GATEWAY_AUTH_REQUIRED_ERROR_CODE,
          message: "Authorization missing",
        },
      }),
    };
    const presentation = presentOpencodeSessionError(error);
    expect(presentation.kind).toBe("gateway-auth-required");
    expect(presentation.title).toBe(GATEWAY_AUTH_REQUIRED_TITLE);
    expect(presentation.connectUrl).toBeNull();
  });
});

describe("POL5: BBFF mode Settings surfaces", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("getAdvancedSettingsSections: omits organization-server and agent-access in BBFF mode", () => {
    const sections = getAdvancedSettingsSections(true);
    const ids = sections.map((s) => s.id);
    expect(ids).not.toContain("organization-server");
    expect(ids).not.toContain("agent-access");
    expect(ids).toEqual(["runtime", "config-sources", "workspace-run-mode", "developer"]);
  });

  test("getAdvancedSettingsSections: preserves all sections and order when not BBFF", () => {
    const sections = getAdvancedSettingsSections(false);
    expect(sections).toEqual(ADVANCED_SETTINGS_SECTIONS);
  });

  test("AdvancedView: in BBFF mode renders no Organization server and no Server endpoints text", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          DenAuthProvider,
          null,
          React.createElement(
            DesktopConfigProvider,
            null,
            React.createElement(
              PlatformProvider,
              { value: { platform: "desktop", capabilities: { desktopBootstrap: false }, openLink: () => {} } as any },
              React.createElement(
                LocalProvider,
                null,
                React.createElement(AdvancedView, {
                  busy: false,
                  clientConnected: false,
                  opencodeConnectStatus: null,
                  harnessServerStatus: "not_connected",
                  developerMode: false,
                  toggleDeveloperMode: () => {},
                  opencodeDevModeEnabled: false,
                  openDebugDeepLink: async () => ({ ok: true, message: "" }),
                  canInspectRuntimeConfig: false,
                  getRuntimeConfigStatus: async () => ({} as any),
                  organizationServer: {
                    authBusy: false,
                    baseUrl: "https://app.harness.invalid",
                    baseUrlBusy: false,
                    baseUrlDraft: "https://app.harness.invalid",
                    baseUrlError: null,
                    onApplyBaseUrl: () => {},
                    onBaseUrlDraftChange: () => {},
                    onClearServerConfiguration: () => {},
                    onResetBaseUrlToDefault: () => {},
                    sessionBusy: false,
                  },
                  cloudMcpUrl: null,
                  cloudMcpHealth: null,
                  refreshCloudMcpHealth: async () => null,
                  engineClient: null,
                }),
              ),
            ),
          ),
        ),
      ),
    );
    expect(html).not.toContain("Organization server");
    expect(html).not.toContain("Server endpoints");
    expect(html).not.toContain("Agent access diagnostics");
  });

  test("AdvancedView: in non-BBFF mode renders Organization server and Server endpoints", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          DenAuthProvider,
          null,
          React.createElement(
            DesktopConfigProvider,
            null,
            React.createElement(
              PlatformProvider,
              { value: { platform: "desktop", capabilities: { desktopBootstrap: false }, openLink: () => {} } as any },
              React.createElement(
                LocalProvider,
                null,
                React.createElement(AdvancedView, {
                  busy: false,
                  clientConnected: false,
                  opencodeConnectStatus: null,
                  harnessServerStatus: "not_connected",
                  developerMode: false,
                  toggleDeveloperMode: () => {},
                  opencodeDevModeEnabled: false,
                  openDebugDeepLink: async () => ({ ok: true, message: "" }),
                  canInspectRuntimeConfig: false,
                  getRuntimeConfigStatus: async () => ({} as any),
                  organizationServer: {
                    authBusy: false,
                    baseUrl: "https://app.harness.invalid",
                    baseUrlBusy: false,
                    baseUrlDraft: "https://app.harness.invalid",
                    baseUrlError: null,
                    onApplyBaseUrl: () => {},
                    onBaseUrlDraftChange: () => {},
                    onClearServerConfiguration: () => {},
                    onResetBaseUrlToDefault: () => {},
                    sessionBusy: false,
                  },
                  cloudMcpUrl: null,
                  cloudMcpHealth: null,
                  refreshCloudMcpHealth: async () => null,
                  engineClient: null,
                }),
              ),
            ),
          ),
        ),
      ),
    );
    expect(html).toContain("Organization server");
    expect(html).toContain("Server endpoints");
    expect(html).toContain("Agent access diagnostics");
  });

  test("CloudAccountView: in BBFF mode with fake auth shows email, Sign out, and hides Den content", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const fakeAuth: BbffAuthContextValue = {
      status: "signed_in",
      user: { id: "bbff_user_1", email: "user@example.test" },
      signIn: async () => ({ ok: true }),
      signOut: async () => {},
    };
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          CloudSessionProvider,
          null,
          React.createElement(
            BbffAuthContext.Provider,
            { value: fakeAuth },
            React.createElement(CloudAccountView, {
              developerMode: false,
              session: {
                authBusy: false,
                authError: null,
                baseUrlBusy: false,
                baseUrlDraft: "",
                baseUrlError: null,
                needsOrgSelection: false,
                orgs: [],
                orgsBusy: false,
                orgsError: null,
                sessionBusy: false,
                signinFallbackUrl: null,
                summaryLabel: "Signed out",
                summaryTone: "neutral",
                onActiveOrgChange: () => {},
                onApplyBaseUrl: () => {},
                onBaseUrlDraftChange: () => {},
                onClearAuthError: () => {},
                onOpenBrowserAuth: () => {},
                onOpenControlPlane: () => {},
                onRefreshOrgs: () => {},
                onResetBaseUrl: () => {},
                onSignOut: () => {},
                onSubmitManualAuth: async () => false,
              },
            }),
          ),
        ),
      ),
    );
    expect(html).toContain("user@example.test");
    expect(html).toContain("Sign out");
    expect(html).toContain("Signed in");
    expect(html).toContain("You are signed in to BBFF with this account.");
    expect(html).not.toContain("Sign in and pick an organization");
    expect(html).not.toContain("Organization");
    expect(html).not.toContain("App permissions");
  });

  test("CloudAccountView: in BBFF mode with null auth context renders panel without email and without button", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          CloudSessionProvider,
          null,
          React.createElement(
            BbffAuthContext.Provider,
            { value: null },
            React.createElement(CloudAccountView, {
              developerMode: false,
              session: {
                authBusy: false,
                authError: null,
                baseUrlBusy: false,
                baseUrlDraft: "",
                baseUrlError: null,
                needsOrgSelection: false,
                orgs: [],
                orgsBusy: false,
                orgsError: null,
                sessionBusy: false,
                signinFallbackUrl: null,
                summaryLabel: "Signed out",
                summaryTone: "neutral",
                onActiveOrgChange: () => {},
                onApplyBaseUrl: () => {},
                onBaseUrlDraftChange: () => {},
                onClearAuthError: () => {},
                onOpenBrowserAuth: () => {},
                onOpenControlPlane: () => {},
                onRefreshOrgs: () => {},
                onResetBaseUrl: () => {},
                onSignOut: () => {},
                onSubmitManualAuth: async () => false,
              },
            }),
          ),
        ),
      ),
    );
    expect(html).toContain("Signed in");
    expect(html).toContain("You are signed in to BBFF with this account.");
    expect(html).not.toContain("user@example.test");
    expect(html).not.toContain("Sign out");
  });

  test("CloudAccountView: in non-BBFF mode shows Den header", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          CloudSessionProvider,
          null,
          React.createElement(
            BbffAuthContext.Provider,
            { value: null },
            React.createElement(CloudAccountView, {
              developerMode: false,
              session: {
                authBusy: false,
                authError: null,
                baseUrlBusy: false,
                baseUrlDraft: "",
                baseUrlError: null,
                needsOrgSelection: false,
                orgs: [],
                orgsBusy: false,
                orgsError: null,
                sessionBusy: false,
                signinFallbackUrl: null,
                summaryLabel: "Signed out",
                summaryTone: "neutral",
                onActiveOrgChange: () => {},
                onApplyBaseUrl: () => {},
                onBaseUrlDraftChange: () => {},
                onClearAuthError: () => {},
                onOpenBrowserAuth: () => {},
                onOpenControlPlane: () => {},
                onRefreshOrgs: () => {},
                onResetBaseUrl: () => {},
                onSignOut: () => {},
                onSubmitManualAuth: async () => false,
              },
            }),
          ),
        ),
      ),
    );
    expect(html).toContain("Sign in and pick an organization to access BBFF Cloud.");
  });

  test("CloudAccountView: clicking Sign out calls fake signOut once", async () => {
    const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
    if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

    (window as any).__HARNESS_ELECTRON__ = {
      meta: {
        distribution: {
          flavor: "enterprise",
          appName: "BBFF Desktop",
          appIdentifier: "com.vaishnavjai.bbff",
          protocolScheme: "bbff",
          requireSignin: true,
          requireActivation: false,
          supabaseUrl: "https://example.test",
          supabaseAnonKey: "test-anon-key",
        },
      },
    };

    let signOutCalls = 0;
    const fakeAuth: BbffAuthContextValue = {
      status: "signed_in",
      user: { id: "bbff_user_1", email: "user@example.test" },
      signIn: async () => ({ ok: true }),
      signOut: async () => {
        signOutCalls++;
      },
    };

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              CloudSessionProvider,
              null,
              React.createElement(
                BbffAuthContext.Provider,
                { value: fakeAuth },
                React.createElement(CloudAccountView, {
                  developerMode: false,
                  session: {
                    authBusy: false,
                    authError: null,
                    baseUrlBusy: false,
                    baseUrlDraft: "",
                    baseUrlError: null,
                    needsOrgSelection: false,
                    orgs: [],
                    orgsBusy: false,
                    orgsError: null,
                    sessionBusy: false,
                    signinFallbackUrl: null,
                    summaryLabel: "Signed out",
                    summaryTone: "neutral",
                    onActiveOrgChange: () => {},
                    onApplyBaseUrl: () => {},
                    onBaseUrlDraftChange: () => {},
                    onClearAuthError: () => {},
                    onOpenBrowserAuth: () => {},
                    onOpenControlPlane: () => {},
                    onRefreshOrgs: () => {},
                    onResetBaseUrl: () => {},
                    onSignOut: () => {},
                    onSubmitManualAuth: async () => false,
                  },
                }),
              ),
            ),
          ),
        );
      });

      const buttons = Array.from(container.querySelectorAll("button"));
      const signOutBtn = buttons.find((b) => b.textContent?.trim() === "Sign out");
      expect(signOutBtn).toBeDefined();
      await act(async () => {
        signOutBtn?.click();
      });
      expect(signOutCalls).toBe(1);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      if (registeredDom) await GlobalRegistrator.unregister();
    }
  });

  test("getSettingsTabDescription('cloud-account'): returns 'Your BBFF account.' in BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    expect(getSettingsTabDescription("cloud-account")).toBe("Your BBFF account.");
  });

  test("getSettingsTabDescription('cloud-account'): returns Den description when not BBFF", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    expect(getSettingsTabDescription("cloud-account")).toBe(
      "Sign in, manage your organization, and configure your cloud connection.",
    );
  });

  test("GeneralSettingsView: Cloud card title and description adapt to BBFF mode", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const bbffHtml = renderToStaticMarkup(
      React.createElement(GeneralSettingsView, {
        onNavigateTab: () => {},
        developerMode: false,
        onSendFeedback: () => {},
        onReportIssue: () => {},
      }),
    );
    expect(bbffHtml).toContain("Account");
    expect(bbffHtml).toContain("Your BBFF account and sign-out.");
    expect(bbffHtml).not.toContain("BBFF Cloud account and organization.");

    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const nonBbffHtml = renderToStaticMarkup(
      React.createElement(GeneralSettingsView, {
        onNavigateTab: () => {},
        developerMode: false,
        onSendFeedback: () => {},
        onReportIssue: () => {},
      }),
    );
    expect(nonBbffHtml).toContain("Cloud");
    expect(nonBbffHtml).toContain("BBFF Cloud account and organization.");
  });
});

describe("POL6: en.ts product name rebranding", () => {
  test("en.ts values contain no 'Harness' substring except explicit allow-list", async () => {
    const enModule = await import("../src/i18n/locales/en");
    const en = enModule.default;

    // The allow-list holds ambiguous values left unchanged, each with a one-line reason:
    const ALLOW_LIST: Record<string, string> = {
      // Reserved environment variable prefix HARNESS_ and codebase identifier Harness/OpenCode.
      "settings.environment.validation_reserved": "HARNESS_ and OPENCODE_ names are managed by Harness/OpenCode.",
      // The BBFF chat mode label names the destination screen in the required mode toggle.
      "bbff_chatskin.toggle_harness": "Harness",
    };

    const violations: { key: string; value: string }[] = [];

    for (const [key, value] of Object.entries(en)) {
      if (typeof value === "string" && value.includes("Harness")) {
        if (key in ALLOW_LIST) {
          expect(value).toBe(ALLOW_LIST[key]);
        } else {
          violations.push({ key, value });
        }
      }
    }

    expect(violations).toEqual([]);
  });
});

describe("POL7 Surface a: getCloudSettingsTabs", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("returns no usage tab when isBbffManagedBuild is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    expect(getCloudSettingsTabs()).toEqual(["cloud-account"]);
    expect(getCloudSettingsTabs(true)).toEqual(["cloud-account"]);
    expect(getCloudSettingsTabs()).not.toContain("usage");
  });

  test("returns ['cloud-account', 'usage'] when isBbffManagedBuild is false", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    expect(getCloudSettingsTabs()).toEqual(["cloud-account", "usage"]);
    expect(getCloudSettingsTabs(false)).toEqual(["cloud-account", "usage"]);
    expect(CLOUD_SETTINGS_TABS).toEqual(["cloud-account", "usage"]);
  });
});

describe("POL7 Surface b: Command palette settings items", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("omits settings:usage command when isBbffManagedBuild is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const items = buildCommandPaletteSettingsItems({
      developerMode: false,
      capabilities: { autoUpdate: false },
      onOpenSettings: () => {},
      onOpenExtensions: () => {},
    });
    const usageItem = items.find((item) => item.id === "settings:usage");
    expect(usageItem).toBeUndefined();
  });

  test("includes settings:usage command when isBbffManagedBuild is false", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    const items = buildCommandPaletteSettingsItems({
      developerMode: false,
      capabilities: { autoUpdate: false },
      onOpenSettings: () => {},
      onOpenExtensions: () => {},
    });
    const usageItem = items.find((item) => item.id === "settings:usage");
    expect(usageItem).toBeDefined();
    expect(usageItem?.title).toBe("Usage");
  });
});

describe("POL7 Surface c: Settings overview cards", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("overview cards contain no Usage card in BBFF", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    const bbffHtml = renderToStaticMarkup(
      React.createElement(GeneralSettingsView, {
        onNavigateTab: () => {},
        developerMode: false,
        onSendFeedback: () => {},
        onReportIssue: () => {},
      }),
    );
    expect(bbffHtml).not.toContain("Usage");
  });
});

describe("POL7 Surface d: Settings route parseSettingsPath", () => {
  afterEach(() => {
    restoreWindow();
  });

  test("redirects /settings/usage to cloud-account when isBbffManagedBuild is true", () => {
    stubDistribution({
      supabaseUrl: "https://example.test",
      supabaseAnonKey: "test-anon-key",
    });
    expect(parseSettingsPath("/settings/usage")).toEqual({
      tab: "cloud-account",
      redirectPath: "cloud-account",
    });
    expect(parseSettingsPath("/workspace/workspace_1/settings/usage")).toEqual({
      tab: "cloud-account",
      redirectPath: "cloud-account",
    });
  });

  test("preserves /settings/usage when isBbffManagedBuild is false", () => {
    stubDistribution({
      supabaseUrl: "",
      supabaseAnonKey: "",
    });
    expect(parseSettingsPath("/settings/usage")).toEqual({
      tab: "usage",
      redirectPath: null,
    });
    expect(parseSettingsPath("/workspace/workspace_1/settings/usage")).toEqual({
      tab: "usage",
      redirectPath: null,
    });
  });
});



