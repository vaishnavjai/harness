import { describe, expect, test } from "bun:test";

import { createNdjsonStreamParser } from "../src/app/lib/ndjson-stream-parser";

describe("ndjson stream parser", () => {
  test("parses whole stream in one chunk", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
    });

    parser.push('{"type":"item","content":"hello"}\n{"type":"item","content":" world"}\n{"type":"done"}\n');
    parser.end();

    expect(items).toEqual(["hello", " world"]);
    expect(doneCalled).toBe(1);
  });

  test("splits at every possible byte position of a sample stream", () => {
    const sample = '{"type":"item","content":"alpha"}\n{"type":"item","content":"beta"}\n{"type":"done"}\n';
    for (let i = 0; i <= sample.length; i++) {
      const items: string[] = [];
      let doneCalls = 0;
      const malformed: string[] = [];

      const parser = createNdjsonStreamParser({
        onItem: (c) => items.push(c),
        onDone: () => {
          doneCalls++;
        },
        onMalformed: (l) => malformed.push(l),
      });

      parser.push(sample.slice(0, i));
      parser.push(sample.slice(i));
      parser.end();

      expect(items).toEqual(["alpha", "beta"]);
      expect(doneCalls).toBe(1);
      expect(malformed).toEqual([]);
    }
  });

  test("handles CRLF (\\r\\n) line endings", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
    });

    parser.push('{"type":"item","content":"line1"}\r\n{"type":"item","content":"line2"}\r\n{"type":"done"}\r\n');
    parser.end();

    expect(items).toEqual(["line1", "line2"]);
    expect(doneCalled).toBe(1);
  });

  test("ignores blank lines", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const malformed: string[] = [];
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
      onMalformed: (line) => malformed.push(line),
    });

    parser.push('\n\n  \n\r\n{"type":"item","content":"content"}\n\n   \r\n{"type":"done"}\n\n');
    parser.end();

    expect(items).toEqual(["content"]);
    expect(doneCalled).toBe(1);
    expect(malformed).toEqual([]);
  });

  test("handles malformed line in the middle and continues parsing", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const malformed: string[] = [];
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
      onMalformed: (line) => malformed.push(line),
    });

    parser.push('{"type":"item","content":"first"}\n{not json at all\n{"type":"item","content":"second"}\n{"type":"done"}\n');
    parser.end();

    expect(items).toEqual(["first", "second"]);
    expect(malformed).toEqual(["{not json at all"]);
    expect(doneCalled).toBe(1);
  });

  test("ignores lines with unknown JSON type without error", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
    });

    parser.push('{"type":"status","status":"ok"}\n{"type":"item","content":"hi"}\n{"type":"ping"}\n123\n{"type":"done"}\n');
    parser.end();

    expect(items).toEqual(["hi"]);
    expect(doneCalled).toBe(1);
  });

  test("flushes trailing line without newline when end() is called", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
    });

    parser.push('{"type":"item","content":"tail"}');
    expect(items).toEqual([]);

    parser.end();
    expect(items).toEqual(["tail"]);
    expect(doneCalled).toBe(0);
  });

  test("ignores item lines after done", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
    });

    parser.push('{"type":"item","content":"before"}\n{"type":"done"}\n{"type":"item","content":"after"}\n');
    parser.end();

    expect(items).toEqual(["before"]);
    expect(doneCalled).toBe(1);
  });

  test("calls onDone at most once, and reports segment ends only before done", () => {
    const items: string[] = [];
    let doneCalled = 0;
    let segmentEnds = 0;
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
      onSegmentEnd: () => {
        segmentEnds++;
      },
    });

    parser.push('{"type":"end"}\n{"type":"done"}\n{"type":"done"}\n{"type":"end"}\n');
    parser.end();

    expect(items).toEqual([]);
    expect(doneCalled).toBe(1);
    expect(segmentEnds).toBe(1);
  });

  test("an end line does not finish the reply: items of a later segment still arrive", () => {
    // What n8n sends when the model calls a tool: an empty begin/end, then the answer.
    const stream = [
      '{"type":"begin","metadata":{"nodeName":"Orchestrator Agent (Frontend)","runIndex":0}}',
      '{"type":"end","metadata":{"nodeName":"Orchestrator Agent (Frontend)","runIndex":0}}',
      '{"type":"begin","metadata":{"nodeName":"Orchestrator Agent (Frontend)","runIndex":1}}',
      '{"type":"item","content":"Here are "}',
      '{"type":"item","content":"three places."}',
      '{"type":"end","metadata":{"nodeName":"Orchestrator Agent (Frontend)","runIndex":1}}',
    ].join("\n") + "\n";
    for (let i = 0; i <= stream.length; i++) {
      const items: string[] = [];
      let doneCalled = 0;
      let segmentEnds = 0;
      const parser = createNdjsonStreamParser({
        onItem: (content) => items.push(content),
        onDone: () => {
          doneCalled++;
        },
        onSegmentEnd: () => {
          segmentEnds++;
        },
      });

      parser.push(stream.slice(0, i));
      parser.push(stream.slice(i));
      parser.end();

      expect(items).toEqual(["Here are ", "three places."]);
      expect(segmentEnds).toBe(2);
      expect(doneCalled).toBe(0);
    }
  });

  test("ignores item lines whose content is not a string", () => {
    const items: string[] = [];
    let doneCalled = 0;
    const parser = createNdjsonStreamParser({
      onItem: (content) => items.push(content),
      onDone: () => {
        doneCalled++;
      },
    });

    parser.push('{"type":"item","content":123}\n{"type":"item","content":null}\n{"type":"item"}\n{"type":"item","content":"valid"}\n{"type":"done"}\n');
    parser.end();

    expect(items).toEqual(["valid"]);
    expect(doneCalled).toBe(1);
  });
});
