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
