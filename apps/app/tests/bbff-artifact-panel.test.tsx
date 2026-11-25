/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { detectArtifact, type BbffArtifactEntry } from "../src/app/lib/bbff-artifacts";
import { createBbffChatStore } from "./bbff-user-store";
import type { AccessTokenProvider } from "../src/app/lib/bbff-session";
import type { SupabaseSession } from "../src/app/lib/supabase-auth";
import { t } from "../src/i18n";
import { BASE, CONFIG, FakeAudioContext, FakeWebSocket, installVoiceFakes, json } from "./bbff-voice-fakes";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Reflect.deleteProperty(Element.prototype, "animate");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// react-dom decides at load time whether the DOM has `input` events, and DOMPurify (inside MarkdownBlock) needs a DOM
// to be active, so both load after the DOM exists.
const { createRoot } = await import("react-dom/client");
const DOMPurify = (await import("dompurify")).default;
const { BbffArtifactPanel } = await import("../src/react-app/domains/bbff-chat/bbff-artifact-panel");
const { BbffChatPage } = await import("../src/react-app/domains/bbff-chat/bbff-chat-page");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");

const electron = () => window as unknown as { __HARNESS_ELECTRON__?: unknown };
electron().__HARNESS_ELECTRON__ = { meta: { distribution: CONFIG } };

afterAll(async () => {
  delete electron().__HARNESS_ELECTRON__;
  if (registeredDom) await GlobalRegistrator.unregister();
});

// ---- shared helpers ----

// MarkdownBlock sanitizes with DOMPurify, but under happy-dom DOMPurify does not sanitize: happy-dom's NodeIterator
// ends as soon as DOMPurify removes a node, so the rest of the markup is left untouched (checked: script and onerror
// survive, while allowed tags such as <h1> and <table> get dropped). So these tests put a tiny stand-in on the one
// door MarkdownBlock uses, DOMPurify.sanitize. They prove that artifact markdown reaches the DOM only through that
// door and that the panel adds no other HTML path. They do NOT prove DOMPurify's own filtering; that needs Chromium.
const sanitizeInputs: string[] = [];
const realSanitize = DOMPurify.sanitize;
function standInSanitize(html: string): string {
  sanitizeInputs.push(html);
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

let container: HTMLDivElement;
let root: Root;
let restoreFakes: () => void;
const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const clipboardDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");

beforeEach(() => {
  sanitizeInputs.length = 0;
  (DOMPurify as unknown as { sanitize: unknown }).sanitize = standInSanitize;
  restoreFakes = installVoiceFakes();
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
  globalThis.setTimeout = originalSetTimeout;
  (DOMPurify as unknown as { sanitize: unknown }).sanitize = realSanitize;
  if (clipboardDescriptor) Object.defineProperty(globalThis.navigator, "clipboard", clipboardDescriptor);
  else delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
  delete (window as unknown as { __pwned?: unknown }).__pwned;
  restoreFakes();
});

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const allByTestId = (id: string) => [...container.querySelectorAll(`[data-testid="${id}"]`)];
const panel = () => byTestId("bbff-artifact-panel");
const text = () => container.textContent ?? "";

function buttonByText(label: string, within: ParentNode = container): HTMLButtonElement {
  const found = [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found as HTMLButtonElement;
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
}

async function settle(ms = 15) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function setValue(el: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function entry(id: string, source: string): BbffArtifactEntry {
  const artifact = detectArtifact(source);
  if (!artifact) throw new Error(`not an artifact: ${source}`);
  return { id, artifact };
}

const CODE_TEXT = "Here is the code:\n```ts\nconst a = 1;\nconst b = 2;\n```\nDone.";
const TABLE_TEXT = "Scores:\n\n| name | score |\n| ---- | ----- |\n| ann | 7 |\n| bob | 9 |";
const LONG_TEXT = Array.from({ length: 22 }, (_, i) => `Paragraph line ${i + 1}`).join("\n");
const HOSTILE_TABLE =
  '| a | b |\n| --- | --- |\n| <script>window.__pwned = 1</script> | <img src="x" onerror="window.__pwned = 1"> |';
const HOSTILE_CODE = '```html\n<script>window.__pwned = 1</script>\n<img src="x" onerror="window.__pwned = 1">\n```';

/** Nothing hostile may be live in the page: no script element, no inline handler, nothing ran. */
function expectInert() {
  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("img[onerror]")).toBeNull();
  expect(container.querySelector("[onerror]")).toBeNull();
  expect((window as unknown as { __pwned?: unknown }).__pwned).toBeUndefined();
}

// ---- the panel on its own ----

function Harness({ entries, onClose = () => {} }: { entries: BbffArtifactEntry[]; onClose?: () => void }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  return <BbffArtifactPanel entries={entries} activeId={activeId} onSelect={setActiveId} onClose={onClose} />;
}

async function renderPanel(entries: BbffArtifactEntry[], onClose?: () => void) {
  await act(async () => {
    root.render(<Harness entries={entries} onClose={onClose} />);
  });
}

function fakeClipboard(writeText: (value: string) => Promise<void>) {
  Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText } });
}

/** Holds back the "Copied" reset so a test can run it on demand instead of waiting 1.5 s. */
function holdCopiedReset() {
  const held: Array<() => void> = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === 1500) {
      held.push(fn);
      return 1500 as unknown as ReturnType<typeof setTimeout>;
    }
    return (originalSetTimeout as (...args: unknown[]) => ReturnType<typeof setTimeout>)(fn, ms, ...rest);
  }) as typeof setTimeout;
  return held;
}

describe("BbffArtifactPanel", () => {
  test("code: the language label, the code in <pre><code>, and a Copy button that copies exactly the code", async () => {
    const written: string[] = [];
    fakeClipboard(async (value) => void written.push(value));
    await renderPanel([entry("m1", CODE_TEXT)]);

    expect(byTestId("bbff-artifact-language")?.textContent).toBe("ts");
    const code = panel()!.querySelector("pre > code");
    expect(code?.textContent).toBe("const a = 1;\nconst b = 2;");
    expect(panel()!.querySelector("[role=tablist]")).toBeNull();

    await click(buttonByText(t("bbff_feature.artifacts.copy")));
    expect(written).toEqual(["const a = 1;\nconst b = 2;"]);
  });

  test("Copied shows for 1.5 s and then the button says Copy again", async () => {
    fakeClipboard(async () => {});
    const held = holdCopiedReset();
    await renderPanel([entry("m1", CODE_TEXT)]);

    await click(buttonByText(t("bbff_feature.artifacts.copy")));
    expect(text()).toContain(t("bbff_feature.artifacts.copied"));
    expect(held).toHaveLength(1);

    await act(async () => {
      held[0]!();
    });
    expect(text()).not.toContain(t("bbff_feature.artifacts.copied"));
    expect(buttonByText(t("bbff_feature.artifacts.copy"))).toBeDefined();
  });

  test("a blocked clipboard changes nothing and throws nothing", async () => {
    const held = holdCopiedReset();
    fakeClipboard(async () => {
      throw new Error("denied");
    });
    await renderPanel([entry("m1", CODE_TEXT)]);
    await click(buttonByText(t("bbff_feature.artifacts.copy")));
    expect(text()).not.toContain(t("bbff_feature.artifacts.copied"));
    expect(held).toHaveLength(0);

    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: undefined });
    await click(buttonByText(t("bbff_feature.artifacts.copy")));
    expect(text()).not.toContain(t("bbff_feature.artifacts.copied"));
  });

  test("a table renders through MarkdownBlock as a real table", async () => {
    await renderPanel([entry("m1", TABLE_TEXT)]);
    const table = panel()!.querySelector("table");
    expect(table).not.toBeNull();
    expect([...table!.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["name", "score"]);
    expect([...table!.querySelectorAll("td")].map((td) => td.textContent)).toEqual(["ann", "7", "bob", "9"]);
    expect(panel()!.querySelector("pre")).toBeNull();
    expect(buttonByText(t("bbff_feature.artifacts.close"))).toBeDefined();
  });

  test("a long answer renders through MarkdownBlock", async () => {
    await renderPanel([entry("m1", `# Plan\n\n- one\n- two\n\n${LONG_TEXT}`)]);
    expect(panel()!.querySelector("h1")?.textContent).toBe("Plan");
    expect([...panel()!.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["one", "two"]);
  });

  test("several artifacts show tabs; the newest is shown first, and clicking a tab switches", async () => {
    await renderPanel([entry("m1", CODE_TEXT), entry("m2", TABLE_TEXT), entry("m3", LONG_TEXT)]);
    const tabs = [...panel()!.querySelectorAll("[role=tab]")];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Code · ts", "Table", "Long answer"]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
    expect(text()).toContain("Paragraph line 22");

    await click(tabs[0]!);
    expect(panel()!.querySelector("pre > code")?.textContent).toBe("const a = 1;\nconst b = 2;");
    expect(text()).not.toContain("Paragraph line 22");
    expect([...panel()!.querySelectorAll("[role=tab]")].map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);

    await click(panel()!.querySelectorAll("[role=tab]")[1]!);
    expect(panel()!.querySelector("table")).not.toBeNull();
    expect(panel()!.querySelector("pre")).toBeNull();
  });

  test("Copied belongs to the tab it was clicked on", async () => {
    fakeClipboard(async () => {});
    holdCopiedReset();
    await renderPanel([entry("m1", CODE_TEXT), entry("m2", "```py\nprint(1)\n```")]);
    await click(panel()!.querySelectorAll("[role=tab]")[0]!);
    await click(buttonByText(t("bbff_feature.artifacts.copy")));
    expect(text()).toContain(t("bbff_feature.artifacts.copied"));
    await click(panel()!.querySelectorAll("[role=tab]")[1]!);
    expect(text()).not.toContain(t("bbff_feature.artifacts.copied"));
    expect(buttonByText(t("bbff_feature.artifacts.copy"))).toBeDefined();
  });

  test("Close calls onClose", async () => {
    let closed = 0;
    await renderPanel([entry("m1", CODE_TEXT)], () => closed++);
    await click(buttonByText(t("bbff_feature.artifacts.close")));
    expect(closed).toBe(1);
  });

  test("an id that is gone falls back to the newest entry; no entries render nothing", async () => {
    await act(async () => {
      root.render(
        <BbffArtifactPanel entries={[entry("m1", CODE_TEXT), entry("m2", TABLE_TEXT)]} activeId="gone" onSelect={() => {}} onClose={() => {}} />,
      );
    });
    expect(panel()!.querySelector("table")).not.toBeNull();
    await act(async () => {
      root.render(<BbffArtifactPanel entries={[]} activeId={null} onSelect={() => {}} onClose={() => {}} />);
    });
    expect(panel()).toBeNull();
  });

  test("hostile content stays text or is stripped: nothing live reaches the DOM", async () => {
    await renderPanel([entry("m1", HOSTILE_CODE)]);
    expect(panel()!.querySelector("pre > code")?.textContent).toContain("<script>window.__pwned = 1</script>");
    expect(panel()!.querySelector("pre > code")?.textContent).toContain('<img src="x" onerror="window.__pwned = 1">');
    expectInert();
    expect(sanitizeInputs).toEqual([]); // code is plain text: no HTML is built for it at all

    await renderPanel([entry("m1", HOSTILE_TABLE)]);
    expect(panel()!.querySelector("table")).not.toBeNull();
    expect(sanitizeInputs.some((html) => html.includes("<script>window.__pwned = 1</script>"))).toBe(true); // it went through the one door
    expectInert();

    sanitizeInputs.length = 0;
    await renderPanel([entry("m1", `${LONG_TEXT}\n<script>window.__pwned = 1</script>\n<img src="x" onerror="window.__pwned = 1">`)]);
    expect(panel()!.textContent).toContain("Paragraph line 22");
    expect(sanitizeInputs.some((html) => html.includes("onerror="))).toBe(true);
    expectInert();
  });
});

// ---- the chat page with the real hook, the real stream client and a fake backend ----

const SIGNED_URL = "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent-test&conversation_signature=sig-1";
const METADATA = {
  type: "conversation_initiation_metadata",
  conversation_initiation_metadata_event: { agent_output_audio_format: "pcm_16000", user_input_audio_format: "pcm_16000" },
};

function sessionFor(userId: string, token: string): SupabaseSession {
  return { accessToken: token, refreshToken: `refresh-${userId}`, expiresAt: 4_000_000_000, user: { id: userId, email: `${userId}@example.test` } };
}

function fakeProvider(initial: SupabaseSession | null): AccessTokenProvider {
  let session = initial;
  const subscribers = new Set<(s: SupabaseSession | null) => void>();
  return {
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
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

class ChatCall {
  readonly body: { message: string; sessionId: string };
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private finished = false;
  readonly stream: ReadableStream<Uint8Array>;
  private readonly encoder = new TextEncoder();

  constructor(rawBody: string) {
    this.body = JSON.parse(rawBody);
    this.stream = new ReadableStream<Uint8Array>({
      start: (c) => {
        this.controller = c;
      },
      cancel: () => {
        this.finished = true;
      },
    });
  }
  private write(line: unknown) {
    if (!this.finished) this.controller.enqueue(this.encoder.encode(`${JSON.stringify(line)}\n`));
  }
  item(content: string) {
    this.write({ type: "item", content });
  }
  end() {
    this.write({ type: "end" });
    this.finished = true;
    this.controller.close();
  }
}

function createBackend() {
  const backend = { chats: [] as ChatCall[], unexpected: [] as string[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(`${BASE}/rest/v1/bbffs?`)) return json([]);
    if (url === `${BASE}/functions/v1/bbff-n8n-chat`) {
      const call = new ChatCall(String(init?.body));
      backend.chats.push(call);
      return new Response(call.stream, { status: 200 });
    }
    if (url === `${BASE}/functions/v1/bbff-voice-agent-token`) return json({ signedUrl: SIGNED_URL, expiresAt: 1_800_000_060_000 });
    backend.unexpected.push(url);
    return new Response("", { status: 500 });
  }) as typeof fetch;
  return backend;
}

type Seed = Array<["user" | "assistant", string]>;

async function mount(seeds: Seed[] = []) {
  const backend = createBackend();
  const store = createBbffChatStore({ storage: memoryStorage() });
  const chatIds = seeds.map((messages) => {
    const chat = store.createChat();
    for (const [role, content] of messages) store.appendMessage(chat.id, { role, content });
    return chat.id;
  });
  await act(async () => {
    root.render(<LocalProvider><BbffChatPage chatOptions={{ storeFor: () => store, tokenProvider: fakeProvider(sessionFor("user-a", "token-a")) }} /></LocalProvider>);
  });
  await settle();
  return { backend, store, chatIds };
}

async function openChat(id: string) {
  const press = (element: HTMLElement) => act(async () => {
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    element.click();
  });
  await press(container.querySelector('[data-testid="bbff-chat-history"]') as HTMLElement);
  await press(document.querySelector(`[data-testid="bbff-history-row"][data-item-id="${id}"] [data-slot="dropdown-menu-item"]`) as HTMLElement);
  await settle();
}

async function send(message: string) {
  await act(async () => {
    setValue(container.querySelector("textarea") as HTMLTextAreaElement, message);
  });
  await act(async () => {
    (container.querySelector('button[aria-label="Send message"]') as HTMLButtonElement).click();
  });
  await settle();
}

async function push(call: ChatCall, ...parts: string[]) {
  await act(async () => {
    for (const part of parts) call.item(part);
  });
  await settle();
}

async function finish(call: ChatCall) {
  await act(async () => {
    call.end();
  });
  await settle();
}

const openButtons = () => allByTestId("bbff-artifact-open");
const toggle = () => byTestId("bbff-artifacts-toggle") as HTMLButtonElement | null;
const SEED: Seed = [
  ["user", "give me code"],
  ["assistant", CODE_TEXT],
  ["user", "and a table"],
  ["assistant", TABLE_TEXT],
  ["user", "thanks"],
  ["assistant", "You are welcome."],
];

describe("BBFF Chat page with artifacts", () => {
  test("Open in panel is on finished messages that have an artifact, and only there; the panel is not opened by itself", async () => {
    const { chatIds } = await mount([SEED]);
    expect(openButtons()).toHaveLength(0); // nothing is loaded until a chat is chosen
    await openChat(chatIds[0]!);
    expect(openButtons().map((b) => b.textContent)).toEqual([t("bbff_feature.artifacts.open"), t("bbff_feature.artifacts.open")]);
    expect(toggle()?.textContent).toBe("Artifacts (2)");
    expect(toggle()?.getAttribute("aria-pressed")).toBe("false");
    expect(panel()).toBeNull();

    // Each button sits under its own message; the plain "You are welcome." has none.
    const messages = [...container.querySelectorAll(".justify-start")].filter((el) => el.querySelector('[data-testid="bbff-artifact-open"]'));
    expect(messages.map((m) => m.textContent?.includes("Here is the code") || m.textContent?.includes("Scores:"))).toEqual([true, true]);
  });

  test("the button opens the panel on that message; Close and the header toggle shut and open it", async () => {
    const { chatIds } = await mount([SEED]);
    await openChat(chatIds[0]!);

    await click(openButtons()[1]!);
    expect(panel()).not.toBeNull();
    expect(panel()!.querySelector("table")).not.toBeNull();
    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
    expect([...panel()!.querySelectorAll("[role=tab]")].map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true"]);

    await click(buttonByText(t("bbff_feature.artifacts.close"), panel()!));
    expect(panel()).toBeNull();

    await click(openButtons()[0]!);
    expect(panel()!.querySelector("pre > code")?.textContent).toBe("const a = 1;\nconst b = 2;");
    await click(toggle()!);
    expect(panel()).toBeNull();
    await click(toggle()!);
    expect(panel()!.querySelector("pre > code")).not.toBeNull(); // the toggle brings back the artifact you were on
  });

  test("with nothing chosen yet, the header toggle opens on the newest artifact", async () => {
    const { chatIds } = await mount([SEED]);
    await openChat(chatIds[0]!);
    await click(toggle()!);
    expect(panel()!.querySelector("table")).not.toBeNull();
    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
  });

  test("the panel is a column of the page next to the chat, not fixed over the app", async () => {
    const { chatIds } = await mount([SEED]);
    await openChat(chatIds[0]!);
    await click(openButtons()[0]!);
    const page = byTestId("bbff-chat-page")!;
    expect(page.contains(panel())).toBe(true);
    expect(panel()!.parentElement).toBe(page);
    expect(page.querySelector("textarea")?.closest("aside")).toBeNull();
    expect(panel()!.className).not.toContain("fixed");
    expect(panel()!.className).not.toContain("absolute");
  });

  test("a streaming message has no button and no toggle until it is finished; finishing does not open the panel", async () => {
    const { backend } = await mount();
    await send("write me code");
    const call = backend.chats[0]!;
    await push(call, "Sure:\n```js\nfoo();\n```\nThat is all");
    expect(text()).toContain("That is all");
    expect(openButtons()).toHaveLength(0);
    expect(toggle()).toBeNull();

    await finish(call);
    expect(openButtons()).toHaveLength(1);
    expect(toggle()?.textContent).toBe("Artifacts (1)");
    expect(panel()).toBeNull();
  });

  test("a stream that ends inside an open fence leaves no artifact", async () => {
    const { backend } = await mount();
    await send("write me code");
    await push(backend.chats[0]!, "Sure:\n```js\nfoo();");
    await finish(backend.chats[0]!);
    expect(openButtons()).toHaveLength(0);
    expect(toggle()).toBeNull();
  });

  test("an earlier message keeps its button while a later reply is still streaming", async () => {
    const { backend } = await mount();
    await send("first");
    await push(backend.chats[0]!, CODE_TEXT);
    await finish(backend.chats[0]!);
    expect(openButtons()).toHaveLength(1);

    await send("second");
    await push(backend.chats[1]!, TABLE_TEXT);
    expect(openButtons()).toHaveLength(1);
    expect(toggle()?.textContent).toBe("Artifacts (1)");
    await finish(backend.chats[1]!);
    expect(openButtons()).toHaveLength(2);
    expect(toggle()?.textContent).toBe("Artifacts (2)");
  });

  test("the panel resets when the active chat changes, and stays closed when you come back", async () => {
    const other: Seed = [
      ["user", "hello"],
      ["assistant", "```py\nprint(1)\n```"],
    ];
    const { chatIds } = await mount([SEED, other]);
    await openChat(chatIds[0]!);
    await click(openButtons()[0]!);
    expect(panel()).not.toBeNull();

    await openChat(chatIds[1]!);
    expect(panel()).toBeNull();
    expect(toggle()?.getAttribute("aria-pressed")).toBe("false");

    await openChat(chatIds[0]!);
    expect(panel()).toBeNull();
    expect(toggle()?.textContent).toBe("Artifacts (2)");

    await click(openButtons()[0]!);
    const newChatButton = [...container.querySelectorAll("button")].find((button) => button.getAttribute("aria-label") === "New chat");
    if (!newChatButton) throw new Error("New chat button not found");
    await click(newChatButton);
    expect(panel()).toBeNull();
    expect(toggle()).toBeNull(); // the new chat has no artifacts
  });

  test("the composer and the thread keep working with the panel open, and new artifacts join it", async () => {
    const { backend, chatIds } = await mount([SEED]);
    await openChat(chatIds[0]!);
    await click(openButtons()[0]!);
    expect(panel()).not.toBeNull();

    await send("one more table");
    expect(backend.chats).toHaveLength(1);
    expect(backend.chats[0]!.body.message).toBe("one more table");
    await push(backend.chats[0]!, "| x | y |\n| --- | --- |\n| 1 | 2 |");
    expect(panel()).not.toBeNull();
    await finish(backend.chats[0]!);
    expect(panel()).not.toBeNull();
    expect(toggle()?.textContent).toBe("Artifacts (3)");
    expect(panel()!.querySelectorAll("[role=tab]")).toHaveLength(3);
    // The artifact the user chose stays; nothing jumps to the new one.
    expect([...panel()!.querySelectorAll("[role=tab]")].map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  });

  test("voice keeps working with the panel open: the spoken reply is played and the panel stays", async () => {
    const { backend, chatIds } = await mount([SEED]);
    await openChat(chatIds[0]!);
    await click(openButtons()[1]!);
    expect(panel()).not.toBeNull();

    await click(byTestId("bbff-voice-mic")!);
    await settle();
    const ws = FakeWebSocket.instances[0]!;
    await act(async () => {
      ws.open();
      ws.receive(METADATA);
    });
    await settle();
    expect(byTestId("bbff-voice-overlay")).not.toBeNull();
    expect(panel()).not.toBeNull();

    await act(async () => {
      ws.receive({ type: "user_transcript", user_transcription_event: { user_transcript: "say hello" } });
    });
    await settle(40);
    await act(async () => {
      ws.receive({
        type: "client_tool_call",
        client_tool_call: { tool_name: "ask_bbff", tool_call_id: "call-1", parameters: { request: "say hello" } },
      });
    });
    await settle(40);
    expect(backend.chats).toHaveLength(1);
    expect(backend.chats[0]!.body.message).toBe("say hello");
    await push(backend.chats[0]!, "Hello there.");
    await finish(backend.chats[0]!);
    await act(async () => {
      ws.receive({ type: "audio", audio_event: { audio_base_64: btoa(""), event_id: 1 } });
    });
    expect(FakeAudioContext.instances[0]!.bufferSources).toHaveLength(1);
    expect(panel()).not.toBeNull();
    expect(panel()!.querySelector("table")).not.toBeNull();
  });

  test("hostile artifacts in the chat are inert in the thread and in the panel", async () => {
    const hostile: Seed = [
      ["user", "x"],
      ["assistant", HOSTILE_TABLE],
      ["user", "y"],
      ["assistant", HOSTILE_CODE],
    ];
    const { chatIds } = await mount([hostile]);
    await openChat(chatIds[0]!);
    expect(openButtons()).toHaveLength(2);
    expectInert();

    sanitizeInputs.length = 0;
    await click(openButtons()[0]!);
    expect(panel()!.querySelector("table")).not.toBeNull();
    expect(sanitizeInputs.some((html) => html.includes("<script>window.__pwned = 1</script>"))).toBe(true);
    expectInert();
    await click(openButtons()[1]!);
    expect(panel()!.querySelector("pre > code")?.textContent).toContain("<script>");
    expectInert();
  });

  test("outside a BBFF build there is no button, no toggle and no panel", async () => {
    const saved = electron().__HARNESS_ELECTRON__;
    electron().__HARNESS_ELECTRON__ = { meta: { distribution: { supabaseUrl: "", supabaseAnonKey: "" } } };
    try {
      const { chatIds } = await mount([SEED]);
      await openChat(chatIds[0]!);
      expect(text()).toContain("You are welcome.");
      expect(openButtons()).toHaveLength(0);
      expect(toggle()).toBeNull();
      expect(panel()).toBeNull();
    } finally {
      electron().__HARNESS_ELECTRON__ = saved;
    }
  });
});

