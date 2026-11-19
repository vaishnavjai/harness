/** @jsxImportSource react */
import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";

const registeredDom = typeof globalThis.window === "undefined" || typeof globalThis.document === "undefined";
if (registeredDom) GlobalRegistrator.register({ url: "http://localhost/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
afterAll(async () => {
  if (registeredDom) await GlobalRegistrator.unregister();
});

const { createRoot } = await import("react-dom/client");
const { PreferencesView } = await import("../src/react-app/domains/settings/pages/preferences-view");
const { BBFF_VOICES } = await import("../src/app/lib/bbff-voices");
const { t } = await import("../src/i18n");

test("the BBFF voice section lists the six voices and choosing one reports its key", async () => {
  const chosen: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <PreferencesView
        busy={false}
        showThinking
        onToggleShowThinking={() => {}}
        autoCompactContext={false}
        autoCompactContextBusy={false}
        onToggleAutoCompactContext={() => {}}
        desktopNotifications="off"
        onDesktopNotificationsChange={() => {}}
        linkOpenDestination="harness"
        onLinkOpenDestinationChange={() => {}}
        bbffVoice="eric"
        onBbffVoiceChange={(key) => chosen.push(key)}
      />,
    ),
  );

  expect(container.textContent).toContain(t("settings.bbff_voice.title"));
  expect(container.textContent).toContain(t("settings.bbff_voice.hint"));
  const trigger = container.querySelector<HTMLElement>(`[aria-label="${t("settings.bbff_voice.title")}"]`)!;
  await act(async () => {
    trigger.click();
  });
  const options = [...document.querySelectorAll<HTMLElement>("[role=option]")];
  expect(options.map((option) => option.textContent)).toEqual(BBFF_VOICES.map((voice) => voice.name));

  await act(async () => {
    const sarah = options.find((option) => option.textContent === "Sarah")!;
    sarah.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true }));
    sarah.click();
  });
  expect(chosen).toEqual(["sarah"]);
  await act(async () => root.unmount());
});
