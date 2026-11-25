/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";
import { InputPill } from "../src/react-app/design-system/bbff/input-pill";
import { LocalProvider } from "../src/react-app/kernel/local-provider";
import { BbffChatPage } from "../src/react-app/domains/bbff-chat/bbff-chat-page";
import { createBbffChatStore } from "./bbff-user-store";
import { createAccessTokenProvider } from "../src/app/lib/bbff-session";

function markupFor(count: number) {
  const data = new Map<string, string>();
  const store = createBbffChatStore({ storage: { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) } });
  let chatId: string | undefined;
  if (count > 0) {
    const chat = store.createChat();
    chatId = chat.id;
    for (let index = 0; index < count; index += 1) store.appendMessage(chat.id, { role: index % 2 === 0 ? "user" : "assistant", content: `message ${index}` });
  }
  return renderToStaticMarkup(<MemoryRouter><LocalProvider><BbffChatPage chatId={chatId} chatOptions={{ storeFor: () => store, tokenProvider: createAccessTokenProvider({ readSession: async () => null }) }} /></LocalProvider></MemoryRouter>);
}

describe("BBFF chat skin", () => {
  test("uses the dark skin, headline and mode toggle without the old title or Online pill", () => {
    const markup = markupFor(0);
    expect(markup).toContain('data-bbff-skin="dark"');
    expect(markup).toContain("What&#x27;s on your mind today?");
    expect(markup).toContain('aria-label="Mode"');
    expect(markup).toContain('aria-checked="true"');
    expect(markup).toContain("Chat");
    expect(markup).toContain("Harness");
    expect(markup).not.toContain("Online");
    expect(markup).not.toContain(">BBFF Chat</h1>");
    expect(markup).toContain('data-testid="bbff-avatar-slot"');
  });

  test("keeps the headline through two messages and hides it at three", () => {
    expect(markupFor(1)).toContain('data-testid="bbff-empty-state"');
    expect(markupFor(2)).toContain('data-testid="bbff-empty-state"');
    expect(markupFor(3)).not.toContain('data-testid="bbff-empty-state"');
    expect(markupFor(1)).not.toContain('data-testid="bbff-avatar-slot"');
  });

  test("shows the signed-out authentication notice", async () => {
    if (!globalThis.document) GlobalRegistrator.register({ url: "http://localhost/" });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<MemoryRouter><LocalProvider><BbffChatPage chatOptions={{ tokenProvider: createAccessTokenProvider({ readSession: async () => null }) }} /></LocalProvider></MemoryRouter>);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const notice = host.querySelector('[data-testid="bbff-auth-notice"]');
    expect(["Please sign in to chat.", "Supabase is not configured."]).toContain(notice?.textContent);
    await act(async () => root.unmount());
    host.remove();
  });

  test("remeasures the input when its container resizes", async () => {
    if (!globalThis.document) GlobalRegistrator.register({ url: "http://localhost/" });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    let notifyResize: (() => void) | undefined;
    class TestResizeObserver implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) { notifyResize = () => callback([], this); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: TestResizeObserver });
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let width = 320;
    await act(async () => root.render(<InputPill value="" onChange={() => {}} onSubmit={() => {}} placeholder="Ask" sendLabel="Send" ariaLabel="Message" />));
    const textarea = host.querySelector("textarea");
    if (!textarea) throw new Error("Composer textarea not found");
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, get: () => width < 200 ? 72 : 48 });
    await act(async () => { notifyResize?.(); });
    expect(textarea.style.height).toBe("48px");
    width = 180;
    await act(async () => { notifyResize?.(); });
    expect(textarea.style.height).toBe("72px");
    await act(async () => root.unmount());
    host.remove();
  });

  test("choosing Harness navigates to the session route", async () => {
    if (!globalThis.document) GlobalRegistrator.register({ url: "http://localhost/" });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<MemoryRouter><Routes><Route path="/" element={<LocalProvider><BbffChatPage /></LocalProvider>} /><Route path="/session" element={<div data-testid="session-route">Session</div>} /></Routes></MemoryRouter>));
    const harness = host.querySelectorAll('[role="radio"]')[1];
    if (!harness) throw new Error("Harness mode option not found");
    await act(async () => harness.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(host.querySelector('[data-testid="session-route"]')).not.toBeNull();
    await act(async () => root.unmount());
    host.remove();
  });

  test("composer sends on Enter, preserves Shift+Enter, enforces the limit and can stop", async () => {
    if (!globalThis.document) GlobalRegistrator.register({ url: "http://localhost/" });
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const sent: string[] = [];
    let stopped = 0;
    function ComposerHarness() {
      const [value, setValue] = useState("");
      return <InputPill value={value} onChange={setValue} onSubmit={() => sent.push("sent")} placeholder="Ask" sendLabel="Send" ariaLabel="Message" onStop={() => { stopped += 1; }} sendDisabled={value.length > 8000} sendTestId="send" />;
    }
    await act(async () => root.render(<ComposerHarness />));
    const textarea = host.querySelector("textarea");
    const send = host.querySelector("[data-testid='send']");
    if (!textarea || !send) throw new Error("Composer controls not found");
    expect(send.hasAttribute("disabled")).toBe(true);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "hello");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, shiftKey: true }));
    });
    expect(sent).toHaveLength(0);
    await act(async () => textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(sent).toEqual(["sent"]);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "x".repeat(8001));
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(send.hasAttribute("disabled")).toBe(true);
    await act(async () => root.render(<InputPill value="busy" onChange={() => {}} onSubmit={() => {}} placeholder="Ask" sendLabel="Send" ariaLabel="Message" busy onStop={() => { stopped += 1; }} stopLabel="Stop generating" />));
    const stop = host.querySelector('[aria-label="Stop generating"]');
    if (!stop) throw new Error("Stop button not found");
    await act(async () => stop.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(stopped).toBe(1);
    await act(async () => root.unmount());
    host.remove();
  });
});
