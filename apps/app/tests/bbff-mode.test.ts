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
import {
  JoinOrganizationDialog,
  shouldShowJoinOrganizationDialog,
} from "../src/react-app/domains/cloud/join-organization-dialog";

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
