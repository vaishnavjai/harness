/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, useState } from "react";
import { MemoryRouter } from "react-router";

GlobalRegistrator.register({ url: "http://localhost/" });
Reflect.deleteProperty(Element.prototype, "animate");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: (query: string) => ({ matches: query.includes("prefers-reduced-motion"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }),
});
const { createRoot } = await import("react-dom/client");
const { bbffMotion, cubicBezier, enterProps, exitProps, milliseconds, rowStagger } = await import("../src/react-app/design-system/bbff/motion");
const { SegmentedToggle } = await import("../src/react-app/design-system/bbff/segmented-toggle");
const { BbffChatPage } = await import("../src/react-app/domains/bbff-chat/bbff-chat-page");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
const { createAccessTokenProvider } = await import("../src/app/lib/bbff-session");

const source = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const css = source("../src/styles/bbff-skin.css");
const MOTION_SOURCES = [
  "../src/react-app/design-system/bbff/motion.ts",
  "../src/react-app/design-system/bbff/screen-fade.tsx",
  "../src/react-app/design-system/bbff/input-pill.tsx",
  "../src/react-app/design-system/bbff/segmented-toggle.tsx",
  "../src/react-app/domains/bbff-chat/bbff-chat-page.tsx",
  "../src/react-app/domains/bbff-shared/bbff-top-cluster.tsx",
  "../src/react-app/domains/bbff-shared/bbff-history-menu.tsx",
  "../src/react-app/domains/session/sidebar/bbff-pill-nav.tsx",
];

function cssVariable(name: string): string {
  const match = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!match?.[1]) throw new Error(`missing ${name}`);
  return match[1].trim();
}

describe("BBFF motion tokens", () => {
  test("TS tokens match the spec numbers", () => {
    expect(bbffMotion.ease.standard).toEqual([0.2, 0, 0, 1]);
    expect(bbffMotion.ease.decelerate).toEqual([0, 0, 0, 1]);
    expect(bbffMotion.ease.accelerate).toEqual([0.3, 0, 1, 1]);
    expect(bbffMotion.duration).toEqual({ instant: 0.09, fast: 0.16, base: 0.24, slow: 0.4, hero: 0.7 });
    expect(bbffMotion.exitRatio).toBe(0.7);
    expect(bbffMotion.spring.ui).toEqual({ type: "spring", stiffness: 420, damping: 36, mass: 0.9 });
    expect(bbffMotion.spring.gentle).toEqual({ type: "spring", stiffness: 260, damping: 30 });
    expect(bbffMotion.stagger.step).toBe(0.04);
    expect(bbffMotion.stagger.maxRows).toBe(8);
  });

  test("CSS variables carry the same numbers", () => {
    for (const ease of ["standard", "decelerate", "accelerate"] as const) expect(cssVariable(`--bbff-ease-${ease}`)).toBe(cubicBezier(ease));
    for (const duration of ["instant", "fast", "base", "slow", "hero"] as const) expect(cssVariable(`--bbff-duration-${duration}`)).toBe(milliseconds(duration));
    expect(cssVariable("--bbff-duration-reduced")).toBe(`${bbffMotion.reducedDuration * 1000}ms`);
    expect(cssVariable("--bbff-exit-ratio")).toBe(String(bbffMotion.exitRatio));
    expect(cssVariable("--bbff-scrim")).toBe("rgba(0, 0, 0, 0.35)");
  });

  test("reduced motion collapses every enter to a 120 ms opacity fade", () => {
    const reduced = enterProps({ y: 12, scale: 0.98, blur: 8, delay: 0.3, duration: "hero", spring: "ui" }, true);
    expect(reduced.initial).toEqual({ opacity: 0 });
    expect(reduced.animate).toEqual({ opacity: 1 });
    expect(reduced.transition).toMatchObject({ duration: 0.12 });
    expect(JSON.stringify(reduced)).not.toMatch(/delay|blur|scale|"y"/);
    expect(exitProps("base", true).transition).toMatchObject({ duration: 0.12 });
    expect(rowStagger(5, true)).toBe(0);
  });

  test("full motion enters with translate, scale and blur, and exits at 70 percent", () => {
    const full = enterProps({ y: 12, blur: 8, duration: "hero" }, false);
    expect(full.initial).toEqual({ opacity: 0, y: 12, filter: "blur(8px)" });
    expect(full.animate).toEqual({ opacity: 1, y: 0, filter: "blur(0px)" });
    expect(exitProps("base", false).transition).toMatchObject({ duration: 0.24 * 0.7 });
  });

  test("list stagger is 40 ms and stops after eight rows", () => {
    expect(rowStagger(0, false)).toBe(0);
    expect(rowStagger(3, false)).toBeCloseTo(0.12);
    expect(rowStagger(7, false)).toBeCloseTo(0.28);
    expect(rowStagger(8, false)).toBe(0);
  });

  test("the pill tooltip group waits 400 ms first and is wired to the tokens", () => {
    expect(bbffMotion.tooltip).toEqual({ delay: 400, groupTimeout: 400 });
    expect(source("../src/react-app/domains/session/sidebar/bbff-pill-nav.tsx")).toContain("<TooltipProvider delay={bbffMotion.tooltip.delay} timeout={bbffMotion.tooltip.groupTimeout}>");
  });
});

describe("BBFF motion guardrails", () => {
  test("no motion code or keyframe animates width, height, top, left or margin", () => {
    const forbidden = /\b(width|height|top|left|right|bottom|margin[A-Za-z]*)\s*:/;
    for (const path of MOTION_SOURCES) {
      const text = source(path);
      for (const block of text.match(/\b(initial|animate|exit|whileTap|whileHover)=\{\{[^}]*\}\}/g) ?? []) expect(block).not.toMatch(forbidden);
      if (path.endsWith("motion.ts")) expect(text).not.toMatch(forbidden);
    }
    for (const block of css.match(/@keyframes[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g) ?? []) expect(block).not.toMatch(/\b(width|height|top|left|margin[a-z-]*)\s*:/);
  });

  test("the streaming dots loop only without a reduced-motion preference", () => {
    expect(css).toMatch(/\[data-bbff-streaming-dots\] span \{ animation: bbff-dot-wave 1\.2s/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\[data-bbff-streaming-dots\] span \{ animation: none;/);
  });

  test("menus, popovers, dialogs and tooltips animate from scale .96 and fall back to opacity", () => {
    expect(css).toContain("--bbff-pop-scale, 0.96");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*@keyframes bbff-pop-in \{ from \{ opacity: 0; \} \}/);
  });
});

describe("BBFF toggle indicator", () => {
  function Harness() {
    const [value, setValue] = useState<"chat" | "harness">("chat");
    return <SegmentedToggle ariaLabel="Mode" value={value} onChange={setValue} options={[{ value: "chat", label: "Chat" }, { value: "harness", label: "Harness" }]} />;
  }

  test("exists once and follows the selection", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<Harness />));
    expect(host.querySelectorAll("[data-bbff-toggle-indicator]").length).toBe(1);
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(buttons[0]?.querySelector("[data-bbff-toggle-indicator]")).not.toBeNull();
    await act(async () => buttons[1]?.click());
    expect(host.querySelectorAll("[data-bbff-toggle-indicator]").length).toBe(1);
    expect(buttons[1]?.querySelector("[data-bbff-toggle-indicator]")).not.toBeNull();
    expect(buttons[0]?.querySelector("[data-bbff-toggle-indicator]")).toBeNull();
    await act(async () => root.unmount());
    host.remove();
  });
});

describe("BBFF chat page under reduced motion", () => {
  test("renders with opacity-only starting values and no blur on the headline", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(<MemoryRouter><LocalProvider><BbffChatPage chatOptions={{ tokenProvider: createAccessTokenProvider({ readSession: async () => null }) }} /></LocalProvider></MemoryRouter>);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const headline = host.querySelector("h1")?.parentElement;
    expect(headline?.getAttribute("style") ?? "").not.toMatch(/blur|transform|translate|scale/);
    const dock = host.querySelector('[data-testid="bbff-chat-input"]')?.closest("[style]");
    expect(dock?.getAttribute("style") ?? "").not.toMatch(/blur|translate|scale/);
    expect(host.querySelectorAll("[data-bbff-toggle-indicator]").length).toBe(1);
    await act(async () => root.unmount());
    host.remove();
  });
});
