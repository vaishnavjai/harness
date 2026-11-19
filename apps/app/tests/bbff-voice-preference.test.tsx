/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
afterAll(async () => {
  if (registeredDom) await GlobalRegistrator.unregister();
});

const { createRoot } = await import("react-dom/client");
const { LocalProvider, useLocal } = await import("../src/react-app/kernel/local-provider");
const { LOCAL_PREFERENCES_KEY } = await import("../src/react-app/kernel/local-preferences-storage");

let container: HTMLDivElement;
beforeEach(() => {
  window.localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  window.localStorage.clear();
  container.remove();
});

function Probe() {
  return <span data-testid="voice">{useLocal().prefs.bbffVoice}</span>;
}

async function loadedVoice(stored: Record<string, unknown> | null) {
  if (stored) window.localStorage.setItem(LOCAL_PREFERENCES_KEY, JSON.stringify(stored));
  const root = createRoot(container);
  await act(async () => root.render(<LocalProvider><Probe /></LocalProvider>));
  const text = container.querySelector("[data-testid=voice]")?.textContent;
  await act(async () => root.unmount());
  return text;
}

test("an unknown stored voice loads as Eric", async () => {
  expect(await loadedVoice({ bbffVoice: "bogus" })).toBe("eric");
});

test("a missing stored voice loads as Eric", async () => {
  expect(await loadedVoice(null)).toBe("eric");
});

test("a known stored voice is kept", async () => {
  expect(await loadedVoice({ bbffVoice: "brian" })).toBe("brian");
});
