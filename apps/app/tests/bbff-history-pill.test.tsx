/** @jsxImportSource react */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BbffHistoryPill } from "../src/react-app/domains/bbff-shared/bbff-history-pill";

GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
const roots: Root[] = [];
afterEach(() => { act(() => roots.splice(0).forEach((root) => root.unmount())); document.body.replaceChildren(); });
afterAll(async () => { await GlobalRegistrator.unregister(); });

describe("BBFF history pill", () => {
  test("renders session options and reports the selected id", () => {
    const onSelect = mock((_id: string | null) => {});
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(<BbffHistoryPill ariaLabel="History" value="one" options={[{ id: "one", title: "First" }, { id: "two", title: "Second" }]} placeholderLabel="New session" onSelect={onSelect} />));
    const select = host.querySelector("select");
    expect(Array.from(select?.options ?? []).map((option) => option.textContent)).toEqual(["New session", "First", "Second"]);
    act(() => { if (select) { select.value = "two"; select.dispatchEvent(new Event("change", { bubbles: true })); } });
    expect(onSelect).toHaveBeenCalledWith("two");
  });
});
