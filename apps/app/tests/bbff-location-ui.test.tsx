/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) {
  GlobalRegistrator.register({ url: "http://localhost/" });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const settingsModule = await import("../src/react-app/domains/bbff-location/bbff-location-settings");
const { BbffLocationSettings } = settingsModule;

// Fake BBFF build: the data client reads its config from the distribution, as in production.
const BASE = "https://fake-project.supabase.test";
(window as unknown as { __HARNESS_ELECTRON__: unknown }).__HARNESS_ELECTRON__ = {
  meta: { distribution: { supabaseUrl: BASE, supabaseAnonKey: "fake-anon-key" } },
};

afterAll(async () => {
  delete (window as unknown as { __HARNESS_ELECTRON__?: unknown }).__HARNESS_ELECTRON__;
  if (registeredDom) await GlobalRegistrator.unregister();
});

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
type Reply = Response | Error | Promise<Response>;

function fakeFetch(replies: Reply[]) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const next = replies.shift() ?? new Response("[]", { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { impl, calls };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function row(overrides: Record<string, unknown> = {}) {
  return { ad_location: true, region: "Zürich, Switzerland", precise_location: false, lat: null, lon: null, ...overrides };
}

function sessionFor(userId: string, token: string): SupabaseSession {
  return { accessToken: token, refreshToken: `refresh-${userId}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function fakeProvider(initial: SupabaseSession | null) {
  let session = initial;
  const subscribers = new Set<(s: SupabaseSession | null) => void>();
  const provider: AccessTokenProvider = {
    getToken: async () => session?.accessToken ?? null,
    getSession: async () => session,
    setSession: async (next) => {
      session = next;
      subscribers.forEach((cb) => cb(next));
    },
    signOut: async () => {
      session = null;
      subscribers.forEach((cb) => cb(null));
    },
    subscribe: (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
  };
  return {
    provider,
    switchTo(next: SupabaseSession | null) {
      session = next;
      subscribers.forEach((cb) => cb(next));
    },
  };
}

describe("Location settings section (real hook, real data client, fake fetch)", () => {
  const originalFetch = globalThis.fetch;
  let container: HTMLDivElement;
  let root: Root;
  let calls: Call[];

  function useFetch(replies: Reply[]) {
    const mock = fakeFetch(replies);
    calls = mock.calls;
    globalThis.fetch = mock.impl;
  }

  async function render(provider: AccessTokenProvider) {
    await act(async () => {
      root.render(<BbffLocationSettings options={{ tokenProvider: provider }} />);
    });
    await settle();
  }

  async function settle() {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }

  const text = () => container.textContent ?? "";
  const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
  const field = () => container.querySelector('input[name="region"]') as HTMLInputElement;
  const stateText = () => byTestId("bbff-location-state")?.textContent ?? "";
  const isOn = () => byTestId("bbff-location-state")?.getAttribute("data-enabled") === "true";
  const buttonLabels = () => [...container.querySelectorAll("button")].map((b) => b.textContent?.trim());

  function setValue(el: HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function button(label: string): HTMLButtonElement {
    const found = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    if (!found) throw new Error(`no button ${label}`);
    return found as HTMLButtonElement;
  }

  async function type(value: string) {
    await act(async () => {
      setValue(field(), value);
    });
  }

  async function click(label: string) {
    await act(async () => {
      button(label).click();
    });
    await settle();
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    globalThis.fetch = originalFetch;
  });

  test("the module's default export is the section component the registry loads lazily", () => {
    expect(settingsModule.default).toBe(BbffLocationSettings);
  });

  test("explains what is shared and with whom; shows loading first, then off by default, and reads only the user's own row", async () => {
    let release!: (r: Response) => void;
    useFetch([new Promise<Response>((r) => (release = r))]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(byTestId("bbff-location-loading")).not.toBeNull();
    expect(byTestId("bbff-location-form")).toBeNull();

    await act(async () => {
      release(json([]));
    });
    await settle();

    const explainer = byTestId("bbff-location-explainer")?.textContent ?? "";
    expect(explainer).toContain(t("bbff_feature.location.intro"));
    expect(explainer).toContain("off by default");
    expect(explainer).toContain("turn it off at any time");
    expect(explainer).toContain("Only the text you type is stored");
    expect(explainer).toContain("never uses GPS or your exact position");

    expect(isOn()).toBe(false);
    expect(stateText()).toBe("Local suggestions are off.");
    expect(buttonLabels()).toEqual(["Turn on"]);
    expect(field().value).toBe("");
    expect(byTestId("bbff-location-precise-notice")).toBeNull();

    // Opening the section only reads; nothing is written.
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(calls[0]!.method).toBe("GET");
    expect(url.pathname).toBe("/rest/v1/user_consent");
    expect(url.searchParams.get("user_id")).toBe("eq.user-a");
    expect(calls[0]!.headers.Authorization).toBe("Bearer token-a");
  });

  test("turning on with an invalid value shows the field message and sends nothing; a valid value is saved", async () => {
    useFetch([json([]), json([row({ region: "São Paulo, Brazil" })], 201)]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);

    const cases: Array<[string, string]> = [
      ["http://x.y", t("bbff_feature.location.field_invalid_chars")],
      ["<script>", t("bbff_feature.location.field_invalid_chars")],
      ["a", t("bbff_feature.location.field_too_short")],
      ["", t("bbff_feature.location.field_too_short")],
      ["a".repeat(81), t("bbff_feature.location.field_too_long")],
    ];
    for (const [value, message] of cases) {
      await type(value);
      await click("Turn on");
      expect(byTestId("bbff-location-field-error")?.textContent).toBe(message);
      expect(field().getAttribute("aria-invalid")).toBe("true");
      expect(isOn()).toBe(false);
    }
    expect(calls).toHaveLength(1);

    await type("  São   Paulo, Brazil ");
    // Typing clears the message at once.
    expect(byTestId("bbff-location-field-error")).toBeNull();
    await click("Turn on");
    expect(byTestId("bbff-location-field-error")).toBeNull();

    expect(calls).toHaveLength(2);
    const call = calls[1]!;
    expect(call.method).toBe("POST");
    expect(new URL(call.url).searchParams.get("on_conflict")).toBe("user_id");
    expect(call.headers.Authorization).toBe("Bearer token-a");
    const body = JSON.parse(call.body!);
    expect(body).toMatchObject({
      user_id: "user-a",
      ad_location: true,
      precise_location: false,
      region: "São Paulo, Brazil",
      lat: null,
      lon: null,
    });
    expect(body.granted_at).toBe(body.updated_at);

    expect(isOn()).toBe(true);
    expect(stateText()).toBe("Local suggestions are on for São Paulo, Brazil.");
    expect(buttonLabels()).toEqual(["Change", "Turn off"]);
    expect(field().value).toBe("São Paulo, Brazil");
  });

  test("Change saves a new region; Turn off clears it, switches back to off and empties the field", async () => {
    useFetch([
      json([row({ region: "Bern" })]),
      json([row({ region: "Lausanne" })]),
      json([row({ ad_location: false, region: null })]),
    ]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(stateText()).toBe("Local suggestions are on for Bern.");
    expect(field().value).toBe("Bern");

    await type("Lausanne");
    await click("Change");
    expect(calls).toHaveLength(2);
    expect(JSON.parse(calls[1]!.body!)).toMatchObject({ ad_location: true, region: "Lausanne", precise_location: false });
    expect(stateText()).toBe("Local suggestions are on for Lausanne.");
    expect(field().value).toBe("Lausanne");

    await click("Turn off");
    expect(calls).toHaveLength(3);
    expect(calls[2]!.method).toBe("POST");
    expect(JSON.parse(calls[2]!.body!)).toMatchObject({
      user_id: "user-a",
      ad_location: false,
      precise_location: false,
      region: null,
      lat: null,
      lon: null,
      granted_at: null,
    });
    expect(isOn()).toBe(false);
    expect(stateText()).toBe("Local suggestions are off.");
    expect(buttonLabels()).toEqual(["Turn on"]);
    expect(field().value).toBe("");
  });

  test("on without a stored region says so and asks for one", async () => {
    useFetch([json([row({ region: null })])]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(isOn()).toBe(true);
    expect(stateText()).toBe(t("bbff_feature.location.state_on_no_region"));
  });

  test("an exact position set from the web app shows a notice; Keep city only removes it and keeps consent and region", async () => {
    useFetch([
      json([row({ precise_location: true, lat: 47.3769, lon: 8.5417 })]),
      json([row()]),
    ]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(byTestId("bbff-location-precise-notice")?.textContent).toBe(t("bbff_feature.location.precise_notice"));
    // The coordinates are never shown.
    expect(text()).not.toContain("47.37");
    expect(text()).not.toContain("8.54");
    expect(buttonLabels()).toContain("Keep city only");

    await click("Keep city only");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.method).toBe("PATCH");
    expect(new URL(calls[1]!.url).searchParams.get("user_id")).toBe("eq.user-a");
    const body = JSON.parse(calls[1]!.body!);
    expect(body).toMatchObject({ precise_location: false, lat: null, lon: null });
    expect(body.ad_location).toBeUndefined();
    expect(body.region).toBeUndefined();

    expect(byTestId("bbff-location-precise-notice")).toBeNull();
    expect(buttonLabels()).not.toContain("Keep city only");
    expect(isOn()).toBe(true);
    expect(stateText()).toBe("Local suggestions are on for Zürich, Switzerland.");
  });

  test("stored coordinates alone (flag off) also show the notice; a plain row does not", async () => {
    useFetch([json([row({ precise_location: false, lat: 1.5, lon: 2.5 })])]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(byTestId("bbff-location-precise-notice")).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    useFetch([json([row()])]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(byTestId("bbff-location-precise-notice")).toBeNull();
  });

  test("a failed load shows a short typed message with Try again; retry loads", async () => {
    useFetch([new Response("", { status: 500 }), new Error("offline"), new Response("", { status: 403 }), json([row({ region: "Bern" })])]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(byTestId("bbff-location-error")?.textContent).toContain(t("bbff_feature.location.error_server"));
    expect(byTestId("bbff-location-form")).toBeNull();

    await click("Try again");
    expect(byTestId("bbff-location-error")?.textContent).toContain(t("bbff_feature.location.error_network"));
    await click("Try again");
    expect(byTestId("bbff-location-error")?.textContent).toContain(t("bbff_feature.location.error_forbidden"));
    await click("Try again");
    expect(byTestId("bbff-location-error")).toBeNull();
    expect(stateText()).toBe("Local suggestions are on for Bern.");
    expect(calls).toHaveLength(4);
  });

  test("not signed in shows the sign-in message and sends no request", async () => {
    useFetch([]);
    await render(fakeProvider(null).provider);
    expect(byTestId("bbff-location-error")?.textContent).toContain(t("bbff_feature.location.error_unauthorized"));
    expect(calls).toHaveLength(0);
  });

  test("a failed save keeps the screen, shows a typed message without the region, and can be retried", async () => {
    useFetch([json([]), new Response("db says Quillon Heights is bad", { status: 500 }), json([row({ region: "Quillon Heights" })])]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    await type("Quillon Heights");
    await click("Turn on");
    const alert = byTestId("bbff-location-action-error")?.textContent ?? "";
    expect(alert).toBe(t("bbff_feature.location.error_server"));
    expect(alert).not.toContain("Quillon");
    expect(isOn()).toBe(false);
    expect(field().value).toBe("Quillon Heights");

    await click("Turn on");
    expect(byTestId("bbff-location-action-error")).toBeNull();
    expect(isOn()).toBe(true);
  });

  test("refreshes quietly when the window gets focus, keeps typed text, and a failed refresh keeps what is on screen", async () => {
    useFetch([json([]), json([]), json([row({ region: "Bern" })]), new Response("", { status: 500 })]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    await type("Typ");

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(calls).toHaveLength(2);
    expect(isOn()).toBe(false);
    expect(field().value).toBe("Typ");
    // A quiet refresh never flashes the loading state.
    expect(byTestId("bbff-location-loading")).toBeNull();

    // Consent turned on elsewhere (another device) shows up on the next focus.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(calls).toHaveLength(3);
    expect(stateText()).toBe("Local suggestions are on for Bern.");
    expect(field().value).toBe("Bern");

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(calls).toHaveLength(4);
    expect(byTestId("bbff-location-error")).toBeNull();
    expect(stateText()).toBe("Local suggestions are on for Bern.");
  });

  test("a different user signing in starts over: the old state and unsaved text are gone, and a late answer for the old user is dropped", async () => {
    let releaseB!: (r: Response) => void;
    let releaseA2!: (r: Response) => void;
    useFetch([json([row({ region: "Alice Town" })]), new Promise<Response>((r) => (releaseA2 = r)), new Promise<Response>((r) => (releaseB = r))]);
    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await render(tokens.provider);
    expect(text()).toContain("Alice Town");
    await type("Unsaved text of A");

    // A token refresh for the same user keeps everything and sends nothing.
    await act(async () => {
      tokens.switchTo(sessionFor("user-a", "token-a2"));
    });
    expect(calls).toHaveLength(1);
    expect(field().value).toBe("Unsaved text of A");

    // Sign-out then sign-in of the same user reloads; Bob takes over while that reload is pending.
    await act(async () => {
      tokens.switchTo(null);
    });
    await act(async () => {
      tokens.switchTo(sessionFor("user-a", "token-a3"));
    });
    await act(async () => {
      tokens.switchTo(sessionFor("user-b", "token-b"));
    });
    expect(text()).not.toContain("Alice Town");
    expect(byTestId("bbff-location-loading")).not.toBeNull();

    await act(async () => {
      releaseA2(json([row({ region: "Alice Town" })]));
    });
    await settle();
    expect(text()).not.toContain("Alice Town");

    await act(async () => {
      releaseB(json([]));
    });
    await settle();
    expect(isOn()).toBe(false);
    expect(field().value).toBe("");
    expect(text()).not.toContain("Unsaved text of A");
    expect(calls.at(-1)!.headers.Authorization).toBe("Bearer token-b");
  });

  test("the region stays out of every URL, log line and error message, and the page never asks for a position", async () => {
    const logged: string[] = [];
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const originals = methods.map((m) => console[m]);
    for (const m of methods) {
      console[m] = (...args: unknown[]) => {
        logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      };
    }
    const geolocation = { getCurrentPosition: () => logged.push("getCurrentPosition"), watchPosition: () => logged.push("watchPosition") };
    const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, "geolocation");
    Object.defineProperty(globalThis.navigator, "geolocation", { configurable: true, value: geolocation });
    try {
      useFetch([json([]), new Response("", { status: 500 }), json([row({ region: "Quillon Heights" })]), json([row({ ad_location: false, region: null })])]);
      await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
      await type("Quillon Heights");
      await click("Turn on");
      await click("Turn on");
      await click("Turn off");
    } finally {
      methods.forEach((m, i) => {
        console[m] = originals[i];
      });
      if (navigatorDescriptor) Object.defineProperty(globalThis.navigator, "geolocation", navigatorDescriptor);
      else delete (globalThis.navigator as unknown as { geolocation?: unknown }).geolocation;
    }
    expect(calls).toHaveLength(4);
    for (const call of calls) expect(decodeURIComponent(call.url)).not.toContain("Quillon");
    expect(logged.join("\n")).not.toContain("Quillon");
    expect(logged).toEqual([]);
  });
});
