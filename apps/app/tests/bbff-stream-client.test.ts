import { describe, expect, test } from "bun:test";

import {
  type BbffStreamErrorKind,
  streamBbffChat,
} from "../src/app/lib/bbff-stream-client";

function createMockStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  const encoder = new TextEncoder();
  return {
    stream,
    push(text: string) {
      controller.enqueue(encoder.encode(text));
    },
    error(err: unknown) {
      controller.error(err);
    },
    close() {
      controller.close();
    },
    isCancelled: () => cancelled,
  };
}

describe("bbff stream client", () => {
  test("bearer header present and exact, and body shape matches", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const mock = createMockStream();

    const fetchImpl: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(mock.stream, { status: 200 });
    };

    const streamPromise = streamBbffChat({
      endpoint: "https://api.example.com/v1/chat",
      getToken: async () => "test-token-xyz-123",
      message: "Hello world",
      sessionId: "session-abc-456",
      fetchImpl,
      onItem: () => {},
      onDone: () => {},
      onError: () => {},
    });

    mock.push('{"type":"end"}\n');
    mock.close();
    await streamPromise;

    expect(capturedUrl).toBe("https://api.example.com/v1/chat");
    expect(capturedInit?.method).toBe("POST");
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-token-xyz-123");
    expect(headers["Content-Type"]).toBe("application/json");

    const parsedBody = JSON.parse(String(capturedInit?.body));
    expect(parsedBody).toEqual({
      message: "Hello world",
      sessionId: "session-abc-456",
    });
  });

  test("items arrive incrementally in order against chunk pushes", async () => {
    const mock = createMockStream();
    const order: string[] = [];

    const fetchImpl: typeof fetch = async () => new Response(mock.stream, { status: 200 });

    const streamPromise = streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token-1",
      message: "msg",
      sessionId: "sess",
      fetchImpl,
      onItem: (content) => order.push(`item:${content}`),
      onDone: () => order.push("done"),
      onError: () => {},
    });

    order.push("push:1");
    mock.push('{"type":"item","content":"chunk-1"}\n');
    await new Promise((resolve) => setTimeout(resolve, 15));

    order.push("push:2");
    mock.push('{"type":"item","content":"chunk-2"}\n');
    await new Promise((resolve) => setTimeout(resolve, 15));

    order.push("push:end");
    mock.push('{"type":"end"}\n');
    mock.close();
    await streamPromise;

    expect(order).toEqual([
      "push:1",
      "item:chunk-1",
      "push:2",
      "item:chunk-2",
      "push:end",
      "done",
    ]);
  });

  test("done called once when end line is processed", async () => {
    const mock = createMockStream();
    let doneCalls = 0;

    const fetchImpl: typeof fetch = async () => new Response(mock.stream, { status: 200 });

    const streamPromise = streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token-1",
      message: "msg",
      sessionId: "sess",
      fetchImpl,
      onItem: () => {},
      onDone: () => {
        doneCalls++;
      },
      onError: () => {},
    });

    mock.push('{"type":"item","content":"test"}\n{"type":"end"}\n{"type":"done"}\n');
    mock.close();
    await streamPromise;

    expect(doneCalls).toBe(1);
  });

  test("maps HTTP status codes to error kinds", async () => {
    const cases: Array<{ status: number; expectedKind: BbffStreamErrorKind }> = [
      { status: 401, expectedKind: "unauthorized" },
      { status: 403, expectedKind: "unauthorized" },
      { status: 413, expectedKind: "too_large" },
      { status: 429, expectedKind: "rate_limited" },
      { status: 500, expectedKind: "server" },
      { status: 502, expectedKind: "server" },
      { status: 404, expectedKind: "server" },
    ];

    for (const { status, expectedKind } of cases) {
      let reportedKind: BbffStreamErrorKind | null = null;
      let reportedStatus: number | undefined;

      const fetchImpl: typeof fetch = async () =>
        new Response("error body", { status });

      await streamBbffChat({
        endpoint: "https://api.example.com/chat",
        getToken: async () => "tok",
        message: "m",
        sessionId: "s",
        fetchImpl,
        onItem: () => {},
        onDone: () => {},
        onError: (kind, code) => {
          reportedKind = kind;
          reportedStatus = code;
        },
      });

      expect(reportedKind).toBe(expectedKind);
      expect(reportedStatus).toBe(status);
    }
  });

  test("reports server error when response body is missing", async () => {
    let reportedKind: BbffStreamErrorKind | null = null;
    let reportedStatus: number | undefined;

    const fetchImpl: typeof fetch = async () => {
      const res = new Response(null, { status: 200 });
      Object.defineProperty(res, "body", { value: null });
      return res;
    };

    await streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "tok",
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: () => {},
      onDone: () => {},
      onError: (kind, code) => {
        reportedKind = kind;
        reportedStatus = code;
      },
    });

    expect(reportedKind).toBe("server");
    expect(reportedStatus).toBe(200);
  });

  test("reports unauthorized and skips fetch when token is null", async () => {
    let fetchCalled = false;
    let reportedKind: BbffStreamErrorKind | null = null;

    const fetchImpl: typeof fetch = async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    };

    await streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => null,
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: () => {},
      onDone: () => {},
      onError: (kind) => {
        reportedKind = kind;
      },
    });

    expect(reportedKind).toBe("unauthorized");
    expect(fetchCalled).toBe(false);
  });

  test("reports network error on thrown fetch error", async () => {
    let reportedKind: BbffStreamErrorKind | null = null;

    const fetchImpl: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };

    await streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token",
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: () => {},
      onDone: () => {},
      onError: (kind) => {
        reportedKind = kind;
      },
    });

    expect(reportedKind).toBe("network");
  });

  test("aborts mid-stream without calling onError or onDone, and cancels reader", async () => {
    const mock = createMockStream();
    const abortController = new AbortController();
    const items: string[] = [];
    let doneCalled = false;
    let errorCalled = false;

    const fetchImpl: typeof fetch = async () => new Response(mock.stream, { status: 200 });

    const streamPromise = streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token",
      message: "m",
      sessionId: "s",
      signal: abortController.signal,
      fetchImpl,
      onItem: (c) => items.push(c),
      onDone: () => {
        doneCalled = true;
      },
      onError: () => {
        errorCalled = true;
      },
    });

    mock.push('{"type":"item","content":"first"}\n');
    await new Promise((r) => setTimeout(r, 10));

    abortController.abort();
    await streamPromise;

    expect(items).toEqual(["first"]);
    expect(doneCalled).toBe(false);
    expect(errorCalled).toBe(false);
    expect(mock.isCancelled()).toBe(true);
  });

  test("stream that closes without an end line still calls onDone once", async () => {
    const mock = createMockStream();
    const items: string[] = [];
    let doneCalls = 0;

    const fetchImpl: typeof fetch = async () => new Response(mock.stream, { status: 200 });

    const streamPromise = streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token",
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: (c) => items.push(c),
      onDone: () => {
        doneCalls++;
      },
      onError: () => {},
    });

    mock.push('{"type":"item","content":"only-item"}\n');
    mock.close();
    await streamPromise;

    expect(items).toEqual(["only-item"]);
    expect(doneCalls).toBe(1);
  });

  test("fetch rejecting with net::ERR_CONNECTION_ABORTED calls onError network and never onDone", async () => {
    let errorCalls = 0;
    let reportedKind: BbffStreamErrorKind | null = null;
    let doneCalled = false;

    const fetchImpl: typeof fetch = async () => {
      throw new Error("net::ERR_CONNECTION_ABORTED");
    };

    await streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token",
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: () => {},
      onDone: () => {
        doneCalled = true;
      },
      onError: (kind) => {
        errorCalls++;
        reportedKind = kind;
      },
    });

    expect(errorCalls).toBe(1);
    expect(reportedKind).toBe("network");
    expect(doneCalled).toBe(false);
  });

  test("fetch rejecting with AbortError when signal is aborted stays quiet", async () => {
    const abortController = new AbortController();
    let doneCalled = false;
    let errorCalled = false;

    const fetchImpl: typeof fetch = async () => {
      abortController.abort();
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      throw err;
    };

    await streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token",
      message: "m",
      sessionId: "s",
      signal: abortController.signal,
      fetchImpl,
      onItem: () => {},
      onDone: () => {
        doneCalled = true;
      },
      onError: () => {
        errorCalled = true;
      },
    });

    expect(doneCalled).toBe(false);
    expect(errorCalled).toBe(false);
  });

  test("reader throwing socket closed mid-stream calls onError network once and never onDone", async () => {
    const mock = createMockStream();
    const fetchImpl: typeof fetch = async () => new Response(mock.stream, { status: 200 });

    let errorCalls = 0;
    let reportedKind: BbffStreamErrorKind | null = null;
    let doneCalled = false;
    const items: string[] = [];

    const streamPromise = streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token",
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: (c) => items.push(c),
      onDone: () => {
        doneCalled = true;
      },
      onError: (kind) => {
        errorCalls++;
        reportedKind = kind;
      },
    });

    mock.push('{"type":"item","content":"before-error"}\n');
    await new Promise((r) => setTimeout(r, 10));

    mock.error(new Error("socket closed"));
    await streamPromise;

    expect(items).toEqual(["before-error"]);
    expect(errorCalls).toBe(1);
    expect(reportedKind).toBe("network");
    expect(doneCalled).toBe(false);
  });

  test("stream delivering end line and then erroring calls onDone once and never onError", async () => {
    const mock = createMockStream();
    const fetchImpl: typeof fetch = async () => new Response(mock.stream, { status: 200 });

    let doneCalls = 0;
    let errorCalls = 0;

    const streamPromise = streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => "token",
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: () => {},
      onDone: () => {
        doneCalls++;
      },
      onError: () => {
        errorCalls++;
      },
    });

    mock.push('{"type":"item","content":"all of it"}\n{"type":"end"}\n');
    await new Promise((r) => setTimeout(r, 10));

    mock.error(new Error("socket closed after end"));
    await streamPromise;

    expect(doneCalls).toBe(1);
    expect(errorCalls).toBe(0);
  });

  describe("n8n tool-call streams (empty first segment, answer in the second)", () => {
    const begin = (run: number) => `{"type":"begin","metadata":{"nodeName":"Orchestrator Agent (Frontend)","runIndex":${run}}}\n`;
    const end = (run: number) => `{"type":"end","metadata":{"nodeName":"Orchestrator Agent (Frontend)","runIndex":${run}}}\n`;
    const item = (text: string) => `{"type":"item","content":${JSON.stringify(text)}}\n`;

    function run(onEvent: (e: string) => void) {
      const mock = createMockStream();
      const fetchImpl: typeof fetch = async () => new Response(mock.stream, { status: 200 });
      const promise = streamBbffChat({
        endpoint: "https://api.example.com/chat",
        getToken: async () => "token",
        message: "m",
        sessionId: "s",
        fetchImpl,
        onItem: (c) => onEvent(`item:${c}`),
        onDone: () => onEvent("done"),
        onError: (kind) => onEvent(`error:${kind}`),
      });
      return { mock, promise };
    }
    const tick = () => new Promise((r) => setTimeout(r, 10));

    test("the answer after an empty first segment is delivered, and done waits for the stream to close", async () => {
      const events: string[] = [];
      const { mock, promise } = run((e) => events.push(e));

      mock.push(begin(0) + end(0));
      await tick();
      expect(events).toEqual([]);

      mock.push(begin(1) + item("Here are ") + item("three places.") + end(1));
      await tick();
      expect(events).toEqual(["item:Here are ", "item:three places."]);

      mock.close();
      await promise;
      expect(events).toEqual(["item:Here are ", "item:three places.", "done"]);
    });

    test("text before the tool call and the answer after it both arrive", async () => {
      const events: string[] = [];
      const { mock, promise } = run((e) => events.push(e));

      mock.push(begin(0) + item("Let me look. ") + end(0) + begin(1) + item("Found it.") + end(1));
      mock.close();
      await promise;

      expect(events).toEqual(["item:Let me look. ", "item:Found it.", "done"]);
    });

    test("a stream with no text at all is an error, not a silent empty reply", async () => {
      const events: string[] = [];
      const { mock, promise } = run((e) => events.push(e));

      mock.push(begin(0) + end(0) + item("  ") + begin(1) + end(1));
      mock.close();
      await promise;

      expect(events).toEqual(["item:  ", "error:server"]);
    });

    test("an explicit done with no text is an error too", async () => {
      const events: string[] = [];
      const { mock, promise } = run((e) => events.push(e));

      mock.push('{"type":"done"}\n');
      mock.close();
      await promise;

      expect(events).toEqual(["error:server"]);
    });

    test("the connection dropping after the empty first segment is a network error", async () => {
      const events: string[] = [];
      const { mock, promise } = run((e) => events.push(e));

      mock.push(begin(0) + end(0));
      await tick();
      mock.error(new Error("socket closed"));
      await promise;

      expect(events).toEqual(["error:network"]);
    });

    test("the connection dropping in the middle of the answer is a network error", async () => {
      const events: string[] = [];
      const { mock, promise } = run((e) => events.push(e));

      mock.push(begin(0) + end(0) + begin(1) + item("Here are "));
      await tick();
      mock.error(new Error("socket closed"));
      await promise;

      expect(events).toEqual(["item:Here are ", "error:network"]);
    });
  });

  test("getToken that rejects calls onError network and never calls fetch", async () => {
    let fetchCalled = false;
    let reportedKind: BbffStreamErrorKind | null = null;
    let errorCalls = 0;

    const fetchImpl: typeof fetch = async () => {
      fetchCalled = true;
      return new Response("ok", { status: 200 });
    };

    await streamBbffChat({
      endpoint: "https://api.example.com/chat",
      getToken: async () => {
        throw new Error("token refresh failed");
      },
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: () => {},
      onDone: () => {},
      onError: (kind) => {
        errorCalls++;
        reportedKind = kind;
      },
    });

    expect(errorCalls).toBe(1);
    expect(reportedKind).toBe("network");
    expect(fetchCalled).toBe(false);
  });

  test("bbffId is added to the body only when given, and nothing else about the persona is sent", async () => {
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response('{"type":"end"}\n', { status: 200 });
    };
    const base = {
      endpoint: "https://api.example.com/chat",
      getToken: async () => "tok",
      message: "m",
      sessionId: "s",
      fetchImpl,
      onItem: () => {},
      onDone: () => {},
      onError: () => {},
    };
    await streamBbffChat({ ...base, bbffId: "0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b" });
    await streamBbffChat({ ...base, bbffId: undefined });
    await streamBbffChat({ ...base, bbffId: "" });
    expect(bodies).toEqual([
      { message: "m", sessionId: "s", bbffId: "0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b" },
      { message: "m", sessionId: "s" },
      { message: "m", sessionId: "s" },
    ]);
  });

  test("a 404 saying persona_not_found is its own kind; any other 404 stays a server error", async () => {
    const kinds: BbffStreamErrorKind[] = [];
    for (const body of ['{"error":"persona_not_found"}', '{"error":"something_else"}', "not json"]) {
      await streamBbffChat({
        endpoint: "https://api.example.com/chat",
        getToken: async () => "tok",
        message: "m",
        sessionId: "s",
        bbffId: "0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b",
        fetchImpl: async () => new Response(body, { status: 404 }),
        onItem: () => {},
        onDone: () => {},
        onError: (kind) => {
          kinds.push(kind);
        },
      });
    }
    expect(kinds).toEqual(["persona_not_found", "server", "server"]);
  });
});
