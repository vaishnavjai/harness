/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, test, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Plus, MessageSquare } from "lucide-react";
import { BbffSkinScope, ChatBubble, GlassSurface, GradientHeadline, InputPill, PillIconButton, SegmentedToggle } from "../src/react-app/design-system/bbff";

GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
let roots: Root[] = [];
function render(element: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return { container, rerender: (next: React.ReactNode) => act(() => root.render(next)) };
}
function byRole(container: ParentNode, role: string, name?: string): HTMLElement {
  const native = role === "button" ? "button" : role === "textbox" ? "textarea" : "";
  const selectors = [`[role="${role}"]`, native].filter(Boolean).join(", ");
  const found = Array.from(container.querySelectorAll<HTMLElement>(selectors)).find((element) => !name || element.getAttribute("aria-label") === name || element.textContent?.trim() === name);
  if (!found) throw new Error(`Missing ${role}${name ? ` named ${name}` : ""}`);
  return found;
}
function click(element: HTMLElement) { act(() => element.click()); }
function key(element: HTMLElement, keyName: string, init: KeyboardEventInit = {}) { act(() => { element.focus(); element.dispatchEvent(new KeyboardEvent("keydown", { key: keyName, bubbles: true, ...init })); }); }
function cleanup() { act(() => roots.forEach((root) => root.unmount())); roots = []; document.body.replaceChildren(); }
afterEach(() => cleanup());
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("BBFF skin primitives", () => {
  test("glass surface passes native props to the selected element", () => {
    const handler = mock(() => {});
    const { container } = render(<GlassSurface as="nav" aria-label="Main navigation" data-testid="pill" id="main-nav" onKeyDown={handler}>content</GlassSurface>);
    const nav = container.querySelector("nav");
    expect(nav?.getAttribute("aria-label")).toBe("Main navigation");
    expect(nav?.getAttribute("data-testid")).toBe("pill");
    expect(nav?.id).toBe("main-nav");
    act(() => nav?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("glass surface selects only the requested background", () => {
    const { container, rerender } = render(<GlassSurface>regular</GlassSurface>);
    expect(container.firstElementChild?.className).toContain("bg-[var(--bbff-surface)]");
    expect(container.firstElementChild?.className).not.toContain("bg-[var(--bbff-surface-strong)]");
    rerender(<GlassSurface strong>strong</GlassSurface>);
    expect(container.firstElementChild?.className).toContain("bg-[var(--bbff-surface-strong)]");
    expect(container.firstElementChild?.className).not.toContain("bg-[var(--bbff-surface)]");
  });

  test("scope sets skin and dark theme and passes className", () => {
    const { container } = render(<BbffSkinScope className="extra">content</BbffSkinScope>);
    const scope = container.firstElementChild;
    expect(scope?.getAttribute("data-bbff-skin")).toBe("dark");
    expect(scope?.getAttribute("data-theme")).toBe("dark");
    expect(scope?.classList.contains("extra")).toBe(true);
  });

  test("icon button has accessible label, current and pressed state and handles click/disabled", () => {
    const handler = mock(() => {});
    const { container, rerender } = render(<PillIconButton icon={Plus} label="Add" current pressed onClick={handler} />);
    const button = byRole(container, "button", "Add");
    expect(button.getAttribute("title")).toBe("Add");
    expect(button.getAttribute("aria-current")).toBe("page");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    click(button);
    expect(handler).toHaveBeenCalledTimes(1);
    rerender(<PillIconButton icon={Plus} label="Add" disabled onClick={handler} />);
    click(byRole(container, "button", "Add"));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  test("segmented toggle supports selection and keyboard navigation", () => {
    const change = mock((_value: string) => {});
    const { container } = render(<SegmentedToggle options={[{ value: "one", label: "One" }, { value: "two", label: "Two" }, { value: "three", label: "Three" }]} value="one" onChange={change} ariaLabel="Modes" />);
    const radios = Array.from(container.querySelectorAll<HTMLElement>("[role=radio]"));
    expect(container.querySelector('[role="radiogroup"][aria-label="Modes"]')).toBeTruthy();
    expect(radios).toHaveLength(3);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("tabindex")).toBe("0");
    expect(radios[1]?.getAttribute("tabindex")).toBe("-1");
    click(radios[1]!);
    key(radios[0]!, "ArrowRight");
    key(radios[1]!, "ArrowLeft");
    key(radios[1]!, "Home");
    key(radios[1]!, "End");
    expect(change.mock.calls.map(([value]) => value)).toEqual(["two", "two", "one", "one", "three"]);
  });

  test("input pill submits with Enter and supports multiline, composition, disabled, stop, and changes", () => {
    const submit = mock(() => {});
    const stop = mock(() => {});
    const change = mock((_value: string) => {});
    const { container, rerender } = render(<InputPill value="hello" onChange={change} onSubmit={submit} placeholder="Write" ariaLabel="Message" sendLabel="Send" />);
    const textarea = byRole(container, "textbox", "Message");
    key(textarea, "Enter", { isComposing: false });
    expect(submit).toHaveBeenCalledTimes(1);
    key(textarea, "Enter", { shiftKey: true });
    key(textarea, "Enter", { isComposing: true });
    expect(submit).toHaveBeenCalledTimes(1);
    act(() => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), "value")?.set?.call(textarea, "changed"); textarea.dispatchEvent(new InputEvent("input", { bubbles: true, data: "changed", inputType: "insertText" })); });
    expect(change).toHaveBeenCalledWith("changed");
    rerender(<InputPill value="  " onChange={change} onSubmit={submit} placeholder="Write" ariaLabel="Message" sendLabel="Send" />);
    expect(byRole(container, "button", "Send").hasAttribute("disabled")).toBe(true);
    rerender(<InputPill value="text" disabled onChange={change} onSubmit={submit} placeholder="Write" ariaLabel="Message" sendLabel="Send" />);
    key(byRole(container, "textbox", "Message"), "Enter");
    expect(submit).toHaveBeenCalledTimes(1);
    rerender(<InputPill value="text" busy onStop={stop} stopLabel="Stop" onChange={change} onSubmit={submit} placeholder="Write" ariaLabel="Message" sendLabel="Send" />);
    click(byRole(container, "button", "Stop"));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test("chat bubbles align by role and tail belongs only to user", () => {
    const { container } = render(<><ChatBubble role="user">User</ChatBubble><ChatBubble role="assistant">Assistant</ChatBubble></>);
    const bubbles = container.querySelectorAll("[data-bbff-tail]");
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]?.className).toContain("ml-auto");
    expect(container.textContent).toContain("Assistant");
  });

  test("headline renders requested heading level", () => {
    const { container } = render(<GradientHeadline as="h2">Headline</GradientHeadline>);
    expect(container.querySelector("h2")?.textContent).toBe("Headline");
  });
});
