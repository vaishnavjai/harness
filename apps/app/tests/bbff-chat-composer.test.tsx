/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BbffChatComposer } from "../src/react-app/domains/bbff-chat/bbff-chat-composer";

describe("BbffChatComposer rendering", () => {
  test("renders textarea and send button in default idle state", () => {
    const markup = renderToStaticMarkup(
      <BbffChatComposer onSend={() => {}} />,
    );

    expect(markup).toContain("textarea");
    expect(markup).toContain("Ask me anything...");
    expect(markup).toContain("Send message");
  });

  test("renders stop button when streaming is true", () => {
    const markup = renderToStaticMarkup(
      <BbffChatComposer onSend={() => {}} streaming={true} />,
    );

    expect(markup).toContain("Stop generating");
    expect(markup).not.toContain("Send message");
  });

  test("renders disabled state when disabled is true", () => {
    const markup = renderToStaticMarkup(
      <BbffChatComposer onSend={() => {}} disabled={true} />,
    );

    expect(markup).toContain("Please sign in to send messages");
    expect(markup).toContain("disabled");
  });
});
