import { describe, expect, test } from "bun:test";

import {
  LONG_LINE_THRESHOLD,
  artifactEntries,
  artifactTitle,
  detectArtifact,
} from "../src/app/lib/bbff-artifacts";
import type { BbffMessage } from "../src/app/lib/bbff-chat-store";
import { t } from "../src/i18n";

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

describe("detectArtifact", () => {
  test("a fenced block with a language is a code artifact; the content is the code only", () => {
    const text = "Here you go:\n```ts\nconst a = 1;\nconst b = 2;\n```\nHope that helps.";
    expect(detectArtifact(text)).toEqual({ kind: "code", language: "ts", content: "const a = 1;\nconst b = 2;" });
  });

  test("a fence without a language is language text", () => {
    expect(detectArtifact("```\nplain\n```")).toEqual({ kind: "code", language: "text", content: "plain" });
    expect(detectArtifact("```   \nplain\n```")).toEqual({ kind: "code", language: "text", content: "plain" });
  });

  test("the first fence wins, even when a table or a long answer is also there", () => {
    const text = `${lines(30)}\n| a | b |\n|---|---|\n| 1 | 2 |\n\`\`\`py\nprint(1)\n\`\`\`\n\`\`\`js\nfoo()\n\`\`\``;
    expect(detectArtifact(text)).toEqual({ kind: "code", language: "py", content: "print(1)" });
  });

  test("only the closing fence makes the code an artifact: an open fence is nothing yet, however long the text", () => {
    expect(detectArtifact("Sure:\n```js\nconst a = 1;")).toBeNull();
    expect(detectArtifact("```js\n")).toBeNull();
    expect(detectArtifact("text\n```")).toBeNull();
    expect(detectArtifact(`${lines(40)}\n\`\`\`js\nconst a = 1;`)).toBeNull();
    // The same text becomes a code artifact the moment the closing fence arrives.
    expect(detectArtifact("Sure:\n```js\nconst a = 1;\n```")).toEqual({ kind: "code", language: "js", content: "const a = 1;" });
  });

  test("triple backticks inline in a sentence are not a fence", () => {
    expect(detectArtifact("Use ```x``` to quote.")).toBeNull();
  });

  test("a markdown table is a table artifact", () => {
    const text = "Results:\n\n| name | score |\n| ---- | ----- |\n| a | 1 |";
    expect(detectArtifact(text)).toEqual({ kind: "table", content: text });
    expect(detectArtifact("a | b\n:--|--:\n1 | 2")?.kind).toBe("table");
  });

  test("a pipe without a divider row, or a divider without a pipe, is not a table", () => {
    expect(detectArtifact("a | b\nc | d")).toBeNull();
    expect(detectArtifact("Title\n------")).toBeNull();
    expect(detectArtifact("Title | x\n- one\n- two")).toBeNull();
  });

  test("20 lines is plain, 21 lines is a long answer", () => {
    expect(LONG_LINE_THRESHOLD).toBe(20);
    expect(detectArtifact(lines(20))).toBeNull();
    expect(detectArtifact(lines(21))).toEqual({ kind: "longform", content: lines(21) });
    // A trailing newline is not a line.
    expect(detectArtifact(`${lines(20)}\n\n`)).toBeNull();
  });

  test("short plain text and empty text are not artifacts", () => {
    expect(detectArtifact("2 + 2 = 4")).toBeNull();
    expect(detectArtifact("")).toBeNull();
  });

  test("Windows line endings are read like Unix ones", () => {
    expect(detectArtifact("```js\r\nfoo();\r\n```")).toEqual({ kind: "code", language: "js", content: "foo();" });
    expect(detectArtifact(lines(21).replace(/\n/g, "\r\n"))?.kind).toBe("longform");
  });
});

describe("artifactTitle", () => {
  test("Code with the language, Table, Long answer", () => {
    expect(artifactTitle({ kind: "code", language: "python", content: "" })).toBe("Code · python");
    expect(artifactTitle({ kind: "code", language: "text", content: "" })).toBe("Code · text");
    expect(artifactTitle({ kind: "table", content: "" })).toBe("Table");
    expect(artifactTitle({ kind: "longform", content: "" })).toBe("Long answer");
    expect(t("bbff_feature.artifacts.title_table")).toBe("Table");
  });

  test("a language that looks like a placeholder or a replacement pattern is shown as it is", () => {
    expect(artifactTitle({ kind: "code", language: "$&{language}", content: "" })).toBe("Code · $&{language}");
  });
});

describe("artifactEntries", () => {
  const msg = (id: string, role: "user" | "assistant", content: string): BbffMessage => ({ id, role, content, createdAt: 1 });
  const fence = "```js\nx()\n```";

  test("only assistant messages count, in order, with their message ids", () => {
    const messages = [msg("u1", "user", fence), msg("a1", "assistant", fence), msg("a2", "assistant", "hi"), msg("a3", "assistant", lines(25))];
    expect(artifactEntries(messages, false).map((e) => [e.id, e.artifact.kind])).toEqual([
      ["a1", "code"],
      ["a3", "longform"],
    ]);
  });

  test("the message that is still streaming has no artifact, but the finished ones before it keep theirs", () => {
    const messages = [msg("u1", "user", "go"), msg("a1", "assistant", fence), msg("u2", "user", "again"), msg("a2", "assistant", fence)];
    expect(artifactEntries(messages, true).map((e) => e.id)).toEqual(["a1"]);
    expect(artifactEntries(messages, false).map((e) => e.id)).toEqual(["a1", "a2"]);
  });
});
