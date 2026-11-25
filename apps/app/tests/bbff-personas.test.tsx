/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";

import { BbffDataError } from "../src/app/lib/bbff-data";
import {
  createBbffPersonasApi,
  personaErrorKey,
  validatePersonaInput,
  type BbffPersona,
  type BbffPersonaInput,
} from "../src/app/lib/bbff-personas";
import { createBbffChatStore } from "./bbff-user-store";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) {
  GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.deleteProperty(Element.prototype, "animate");
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, so it must load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const { BbffPersonasPage } = await import("../src/react-app/domains/bbff-personas/bbff-personas-page");
const { BbffChatPage } = await import("../src/react-app/domains/bbff-chat/bbff-chat-page");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");

// Fake BBFF build: the data client reads its config from the distribution, as in production.
const BASE = "https://fake-project.supabase.test";
(window as unknown as { __HARNESS_ELECTRON__: unknown }).__HARNESS_ELECTRON__ = {
  meta: { distribution: { supabaseUrl: BASE, supabaseAnonKey: "fake-anon-key" } },
};

afterAll(async () => {
  delete (window as unknown as { __HARNESS_ELECTRON__?: unknown }).__HARNESS_ELECTRON__;
  if (registeredDom) await GlobalRegistrator.unregister();
});

const CONFIG = { supabaseUrl: BASE, supabaseAnonKey: "fake-anon-key" };
const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
const COLUMNS = "id,name,emoji,accent,instructions,greeting,voice_enabled,created_at";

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

function persona(id: string, name: string, extra?: Partial<BbffPersona>): BbffPersona {
  return { id, name, emoji: "🌿", accent: "sky", instructions: "", greeting: "", voice_enabled: true, created_at: "2026-11-01T00:00:00Z", ...extra };
}

const INPUT: BbffPersonaInput = {
  name: "  Coach  ",
  emoji: " 🌿 ",
  accent: "violet",
  instructions: "Be brief.",
  greeting: "Hi!",
  voice_enabled: false,
};

async function rejection(promise: Promise<unknown>): Promise<BbffDataError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BbffDataError);
    return error as BbffDataError;
  }
  throw new Error("expected the call to reject");
}

describe("persona validation (same rules as the web app schema)", () => {
  test("trims name and emoji, applies defaults, and accepts the limits exactly", () => {
    const result = validatePersonaInput({ name: "  Coach ", emoji: " 🤖 ", accent: "emerald" });
    expect(result).toEqual({
      ok: true,
      value: { name: "Coach", emoji: "🤖", accent: "emerald", instructions: "", greeting: "", voice_enabled: true },
    });
    const edge = validatePersonaInput({
      name: "n".repeat(60),
      emoji: "e".repeat(8),
      accent: "rose",
      instructions: "i".repeat(4000),
      greeting: "g".repeat(500),
      voice_enabled: false,
    });
    expect(edge.ok).toBe(true);
  });

  test("rejects each out-of-range field and names it", () => {
    const fieldsOf = (raw: Parameters<typeof validatePersonaInput>[0]) => {
      const result = validatePersonaInput(raw);
      return result.ok ? [] : result.fields;
    };
    const base = { name: "Coach", emoji: "🌿", accent: "amber" };
    expect(fieldsOf({ ...base, name: "   " })).toEqual(["name"]);
    expect(fieldsOf({ ...base, name: "n".repeat(61) })).toEqual(["name"]);
    expect(fieldsOf({ ...base, emoji: "" })).toEqual(["emoji"]);
    expect(fieldsOf({ ...base, emoji: "e".repeat(9) })).toEqual(["emoji"]);
    expect(fieldsOf({ ...base, accent: "teal" })).toEqual(["accent"]);
    expect(fieldsOf({ ...base, instructions: "i".repeat(4001) })).toEqual(["instructions"]);
    expect(fieldsOf({ ...base, greeting: "g".repeat(501) })).toEqual(["greeting"]);
    expect(fieldsOf({ ...base, voice_enabled: "yes" })).toEqual(["voice_enabled"]);
    expect(fieldsOf({ ...base, instructions: null })).toEqual(["instructions"]);
    expect(fieldsOf({})).toEqual(["name", "emoji", "accent"]);
  });

  test("every data error kind maps to a short English message", () => {
    const kinds = ["unauthorized", "forbidden", "not_found", "rate_limited", "server", "network", "bad_request", "not_configured"] as const;
    for (const kind of kinds) {
      const key = personaErrorKey(new BbffDataError(kind));
      expect(key).toBe(`bbff_feature.personas.error_${kind}`);
      expect(t(key)).not.toBe(key);
    }
    expect(personaErrorKey(new Error("boom"))).toBe("bbff_feature.personas.error_server");
    expect(t("bbff_feature.personas.title")).toBe("BBFFs");
  });
});

describe("persona data calls go through the data client with the user's token", () => {
  function api(replies: Reply[], session: SupabaseSession | null = sessionFor("user-a", "token-a")) {
    const fetchMock = fakeFetch(replies);
    const tokens = fakeProvider(session);
    return { personas: createBbffPersonasApi({ fetchImpl: fetchMock.impl, tokenProvider: tokens.provider, config: CONFIG }), calls: fetchMock.calls };
  }

  test("list selects the bbffs table ordered by created_at with the bearer token and anon apikey", async () => {
    const rows = [persona(ID_A, "First"), persona(ID_B, "Second")];
    const { personas, calls } = api([json(rows)]);
    expect(await personas.list()).toEqual(rows);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/rest/v1/bbffs`);
    expect(url.searchParams.get("select")).toBe(COLUMNS);
    expect(url.searchParams.get("order")).toBe("created_at.asc");
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.headers.Authorization).toBe("Bearer token-a");
    expect(calls[0]!.headers.apikey).toBe("fake-anon-key");
  });

  test("create sends the validated fields with user_id from the session, never from the input", async () => {
    const { personas, calls } = api([json([persona(ID_A, "Coach")], 201)]);
    const spoofed = { ...INPUT, user_id: "someone-else" } as unknown as BbffPersonaInput;
    const row = await personas.create(spoofed);
    expect(row.id).toBe(ID_A);
    expect(calls[0]!.method).toBe("POST");
    expect(new URL(calls[0]!.url).pathname).toBe("/rest/v1/bbffs");
    expect(calls[0]!.headers.Prefer).toBe("return=representation");
    expect(JSON.parse(calls[0]!.body!)).toEqual({
      name: "Coach",
      emoji: "🌿",
      accent: "violet",
      instructions: "Be brief.",
      greeting: "Hi!",
      voice_enabled: false,
      user_id: "user-a",
    });
  });

  test("create falls back to the access token's sub when the session has no user object", async () => {
    const payload = btoa(JSON.stringify({ sub: "user-from-token" })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const { personas, calls } = api([json([persona(ID_A, "Coach")])], {
      accessToken: `header.${payload}.sig`,
      refreshToken: "r",
      expiresAt: 4_000_000_000,
    });
    await personas.create(INPUT);
    expect(JSON.parse(calls[0]!.body!).user_id).toBe("user-from-token");
    expect(calls[0]!.headers.Authorization).toBe(`Bearer header.${payload}.sig`);
  });

  test("invalid input or no session sends nothing", async () => {
    const invalid = api([]);
    expect((await rejection(invalid.personas.create({ ...INPUT, name: "" }))).kind).toBe("bad_request");
    expect(invalid.calls).toHaveLength(0);

    const signedOut = api([], null);
    expect((await rejection(signedOut.personas.create(INPUT))).kind).toBe("unauthorized");
    expect(signedOut.calls).toHaveLength(0);
  });

  test("update patches only the row with that id, sets updated_at, and treats an empty answer as not found", async () => {
    const { personas, calls } = api([json([persona(ID_A, "Coach")]), json([])]);
    await personas.update(ID_A, INPUT);
    const url = new URL(calls[0]!.url);
    expect(calls[0]!.method).toBe("PATCH");
    expect(url.searchParams.get("id")).toBe(`eq.${ID_A}`);
    const body = JSON.parse(calls[0]!.body!);
    expect(body.user_id).toBeUndefined();
    expect(typeof body.updated_at).toBe("string");
    expect(body.name).toBe("Coach");

    expect((await rejection(personas.update(ID_B, INPUT))).kind).toBe("not_found");
    expect(new URL(calls[1]!.url).searchParams.get("id")).toBe(`eq.${ID_B}`);
  });

  test("delete is filtered by id; a non-UUID id is refused before any request", async () => {
    const { personas, calls } = api([json([{ id: ID_A }])]);
    await personas.remove(ID_A);
    expect(calls[0]!.method).toBe("DELETE");
    expect(new URL(calls[0]!.url).searchParams.get("id")).toBe(`eq.${ID_A}`);

    expect((await rejection(personas.remove("1 or 1=1"))).kind).toBe("bad_request");
    expect((await rejection(personas.update("not-an-id", INPUT))).kind).toBe("bad_request");
    expect(calls).toHaveLength(1);
  });

  test("server errors arrive as typed kinds", async () => {
    const { personas } = api([new Response("", { status: 500 }), new Error("offline"), new Response("", { status: 403 })]);
    expect((await rejection(personas.list())).kind).toBe("server");
    expect((await rejection(personas.list())).kind).toBe("network");
    expect((await rejection(personas.list())).kind).toBe("forbidden");
  });
});

describe("BBFFs page (real hook, real data client, fake fetch)", () => {
  const originalFetch = globalThis.fetch;
  const originalConfirm = window.confirm;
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
      root.render(<BbffPersonasPage options={{ tokenProvider: provider }} />);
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

  function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function button(label: string): HTMLButtonElement {
    const found = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
    );
    if (!found) throw new Error(`no button ${label}`);
    return found as HTMLButtonElement;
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
    window.confirm = originalConfirm;
  });

  test("shows loading, then the list in server order; the request carries the signed-in user's token", async () => {
    let release!: (r: Response) => void;
    useFetch([new Promise<Response>((r) => (release = r))]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(byTestId("bbff-personas-loading")).not.toBeNull();
    expect(byTestId("bbff-persona-row")).toBeNull();

    await act(async () => {
      release(json([persona(ID_A, "First"), persona(ID_B, "Second")]));
    });
    await settle();
    const rows = [...container.querySelectorAll('[data-testid="bbff-persona-row"]')].map((r) => r.textContent);
    expect(rows).toEqual(["🌿First", "🌿Second"]);
    expect(calls[0]!.headers.Authorization).toBe("Bearer token-a");
    expect(new URL(calls[0]!.url).pathname).toBe("/rest/v1/bbffs");
  });

  test("empty and error states; retry reloads", async () => {
    useFetch([new Response("", { status: 500 }), json([])]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);
    expect(byTestId("bbff-personas-error")?.textContent).toContain("The service had a problem. Try again.");

    await act(async () => {
      button("Try again").click();
    });
    await settle();
    expect(byTestId("bbff-personas-empty")?.textContent).toContain("No BBFFs yet.");
    expect(calls).toHaveLength(2);
  });

  test("not signed in shows the sign-in message and sends no request", async () => {
    useFetch([]);
    await render(fakeProvider(null).provider);
    expect(byTestId("bbff-personas-error")?.textContent).toContain("Please sign in again.");
    expect(calls).toHaveLength(0);
  });

  test("a different user signing in clears the list at once, and a late answer for the old user is dropped", async () => {
    let releaseA!: (r: Response) => void;
    let releaseB!: (r: Response) => void;
    useFetch([
      json([persona(ID_A, "Alice private")]),
      new Promise<Response>((r) => (releaseA = r)),
      new Promise<Response>((r) => (releaseB = r)),
    ]);
    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await render(tokens.provider);
    expect(text()).toContain("Alice private");

    // A token refresh for the same user keeps the list and sends nothing.
    await act(async () => {
      tokens.switchTo(sessionFor("user-a", "token-a2"));
    });
    expect(text()).toContain("Alice private");
    expect(calls).toHaveLength(1);

    // Sign-out: the list is cleared at once (and no request is sent without a token).
    await act(async () => {
      tokens.switchTo(null);
    });
    expect(text()).not.toContain("Alice private");
    expect(calls).toHaveLength(1);

    // Alice signs in again, and Bob takes over while Alice's reload is still pending.
    await act(async () => {
      tokens.switchTo(sessionFor("user-a", "token-a3"));
    });
    await act(async () => {
      tokens.switchTo(sessionFor("user-b", "token-b"));
    });
    expect(calls).toHaveLength(3);
    expect(calls[1]!.headers.Authorization).toBe("Bearer token-a3");
    expect(text()).not.toContain("Alice private");
    await act(async () => {
      releaseA(json([persona(ID_A, "Alice private")]));
    });
    await settle();
    expect(text()).not.toContain("Alice private");

    await act(async () => {
      releaseB(json([persona(ID_B, "Bob")]));
    });
    await settle();
    expect(text()).toContain("Bob");
    expect(text()).not.toContain("Alice private");
    expect(calls.at(-1)!.headers.Authorization).toBe("Bearer token-b");
  });

  test("create: invalid name shows a message and sends nothing; a valid one posts and appears", async () => {
    useFetch([json([]), json([persona(ID_A, "Coach", { accent: "amber" })], 201)]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);

    await act(async () => {
      button("New BBFF").click();
    });
    expect(byTestId("bbff-persona-editor")).not.toBeNull();

    await act(async () => {
      button("Create").click();
    });
    expect(byTestId("bbff-persona-invalid-name")?.textContent).toBe("Enter a name of 1 to 60 characters.");
    expect(calls).toHaveLength(1);

    const form = byTestId("bbff-persona-editor")!;
    await act(async () => {
      setValue(form.querySelector('input[name="name"]') as HTMLInputElement, "  Coach ");
      setValue(form.querySelector('textarea[name="instructions"]') as HTMLTextAreaElement, "Be brief.");
      (form.querySelector('button[aria-label="Amber"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      button("Create").click();
    });
    await settle();

    expect(calls).toHaveLength(2);
    expect(calls[1]!.method).toBe("POST");
    expect(JSON.parse(calls[1]!.body!)).toEqual({
      name: "Coach",
      emoji: "🤖",
      accent: "amber",
      instructions: "Be brief.",
      greeting: "",
      voice_enabled: true,
      user_id: "user-a",
    });
    expect(byTestId("bbff-persona-editor")).toBeNull();
    expect(text()).toContain("Coach");
  });

  test("edit: saves through PATCH on that id; a save error stays in the editor", async () => {
    useFetch([
      json([persona(ID_A, "Coach", { greeting: "Hello" })]),
      new Response("", { status: 429 }),
      json([persona(ID_A, "Coach 2", { greeting: "Hello" })]),
    ]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);

    await act(async () => {
      button("Edit Coach").click();
    });
    const form = byTestId("bbff-persona-editor")!;
    expect((form.querySelector('textarea[name="greeting"]') as HTMLTextAreaElement).value).toBe("Hello");
    await act(async () => {
      setValue(form.querySelector('input[name="name"]') as HTMLInputElement, "Coach 2");
    });
    await act(async () => {
      button("Save").click();
    });
    await settle();
    expect(byTestId("bbff-persona-save-error")?.textContent).toBe("Too many requests. Wait a moment and try again.");

    await act(async () => {
      button("Save").click();
    });
    await settle();
    expect(calls[2]!.method).toBe("PATCH");
    expect(new URL(calls[2]!.url).searchParams.get("id")).toBe(`eq.${ID_A}`);
    expect(byTestId("bbff-persona-editor")).toBeNull();
    expect(text()).toContain("Coach 2");
  });

  test("delete asks first; cancelling sends nothing, confirming deletes that id", async () => {
    useFetch([json([persona(ID_A, "Coach"), persona(ID_B, "Other")]), json([{ id: ID_A }])]);
    await render(fakeProvider(sessionFor("user-a", "token-a")).provider);

    const asked: string[] = [];
    window.confirm = ((message?: string) => {
      asked.push(String(message));
      return false;
    }) as typeof window.confirm;
    await act(async () => {
      button("Delete Coach").click();
    });
    await settle();
    expect(asked).toEqual(["Delete Coach? This cannot be undone."]);
    expect(calls).toHaveLength(1);

    window.confirm = (() => true) as typeof window.confirm;
    await act(async () => {
      button("Delete Coach").click();
    });
    await settle();
    expect(calls[1]!.method).toBe("DELETE");
    expect(new URL(calls[1]!.url).searchParams.get("id")).toBe(`eq.${ID_A}`);
    const rows = [...container.querySelectorAll('[data-testid="bbff-persona-row"]')].map((r) => r.textContent);
    expect(rows).toEqual(["🌿Other"]);
  });

  // ---- BBFF Chat page: the persona picker and greeting, through the real page ----

  const CHAT_URL = `${BASE}/functions/v1/bbff-n8n-chat`;

  function chatBackend(personaRows: BbffPersona[]) {
    const chatBodies: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${BASE}/rest/v1/bbffs?`)) return json(personaRows);
      if (url === CHAT_URL) {
        chatBodies.push(String(init?.body));
        return new Response('{"type":"item","content":"Sure."}\n{"type":"end"}\n', { status: 200 });
      }
      return new Response("", { status: 500 });
    }) as typeof fetch;
    return chatBodies;
  }

  function memoryStorage() {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
  }

  function choosePersona(value: string) {
    const picker = byTestId("bbff-persona-picker") as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(picker, value);
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  }

  test("chat picker: lists the user's personas; the greeting shows in a new empty chat only and is never stored or sent", async () => {
    const coach = persona(ID_A, "Coach", { greeting: "Hi, I am your coach!", instructions: "SECRET INSTRUCTIONS" });
    const chatBodies = chatBackend([coach, persona(ID_B, "Quiet")]);
    const store = createBbffChatStore({ storage: memoryStorage() });
    const tokens = fakeProvider(sessionFor("user-a", "token-a"));
    await act(async () => {
      root.render(<LocalProvider><BbffChatPage chatOptions={{ storeFor: () => store, tokenProvider: tokens.provider }} /></LocalProvider>);
    });
    await settle();

    const picker = byTestId("bbff-persona-picker") as HTMLSelectElement;
    expect([...picker.options].map((o) => o.textContent)).toEqual(["No persona", "🌿 Coach", "🌿 Quiet"]);
    expect(picker.value).toBe("");
    expect(byTestId("bbff-empty-state")).not.toBeNull();
    expect(byTestId("bbff-persona-greeting")).toBeNull();

    await act(async () => {
      choosePersona(ID_A);
    });
    expect(byTestId("bbff-persona-greeting")?.textContent).toContain("Hi, I am your coach!");
    expect(byTestId("bbff-empty-state")).not.toBeNull();

    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      setValue(textarea, "hello");
    });
    await act(async () => {
      button("Send message").click();
    });
    await settle();

    expect(chatBodies).toHaveLength(1);
    const sent = JSON.parse(chatBodies[0]!);
    const chatId = store.listChats()[0]!.id;
    expect(sent).toEqual({ message: "hello", sessionId: chatId, bbffId: ID_A });
    expect(chatBodies[0]).not.toContain("SECRET INSTRUCTIONS");
    expect(chatBodies[0]).not.toContain("Hi, I am your coach!");
    expect(store.getChat(chatId)!.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "hello"],
      ["assistant", "Sure."],
    ]);
    expect(byTestId("bbff-persona-greeting")).toBeNull();
    expect(text()).not.toContain("Hi, I am your coach!");

    // A new chat starts on the last-used persona, so its greeting shows again; "No persona" removes it.
    await act(async () => {
      byTestId("bbff-new-chat")?.click();
    });
    expect((byTestId("bbff-persona-picker") as HTMLSelectElement).value).toBe(ID_A);
    expect(byTestId("bbff-persona-greeting")).not.toBeNull();
    await act(async () => {
      choosePersona("");
    });
    expect(byTestId("bbff-persona-greeting")).toBeNull();
    expect(byTestId("bbff-empty-state")).not.toBeNull();
  });

  test("chat picker: not shown outside a BBFF build", async () => {
    const electron = (window as unknown as { __HARNESS_ELECTRON__: unknown }).__HARNESS_ELECTRON__;
    (window as unknown as { __HARNESS_ELECTRON__: unknown }).__HARNESS_ELECTRON__ = {
      meta: { distribution: { supabaseUrl: "", supabaseAnonKey: "" } },
    };
    try {
      chatBackend([persona(ID_A, "Coach", { greeting: "Hi" })]);
      const store = createBbffChatStore({ storage: memoryStorage() });
      store.setLastPersona(ID_A);
      await act(async () => {
        root.render(<LocalProvider><BbffChatPage chatOptions={{ storeFor: () => store, tokenProvider: fakeProvider(sessionFor("user-a", "token-a")).provider }} /></LocalProvider>);
      });
      await settle();
      expect(byTestId("bbff-persona-picker")).toBeNull();
      expect(byTestId("bbff-persona-greeting")).toBeNull();
      expect(byTestId("bbff-empty-state")).not.toBeNull();
    } finally {
      (window as unknown as { __HARNESS_ELECTRON__: unknown }).__HARNESS_ELECTRON__ = electron;
    }
  });
});
