import { createNdjsonStreamParser } from "./ndjson-stream-parser";

export type BbffStreamErrorKind =
  | "unauthorized"
  | "rate_limited"
  | "too_large"
  | "server"
  | "network"
  | "persona_not_found";

export type StreamBbffChatArgs = {
  endpoint: string;                       // full URL
  getToken: () => Promise<string | null>; // called once per request
  message: string;
  sessionId: string;
  bbffId?: string;                        // persona id; sent only when set (the server looks up its text)
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;               // default globalThis.fetch
  onItem: (content: string) => void;
  onDone: () => void;
  onError: (kind: BbffStreamErrorKind, status?: number) => void;
};

function isAbortError(err: unknown): boolean {
  if (err instanceof Error) {
    if (err.name === "AbortError") {
      return true;
    }
  }
  if (typeof DOMException !== "undefined" && err instanceof DOMException) {
    return err.name === "AbortError";
  }
  return false;
}

async function errorCode(response: Response): Promise<string | null> {
  try {
    const body = await response.json();
    return typeof body?.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}

export async function streamBbffChat(args: StreamBbffChatArgs): Promise<void> {
  if (args.signal?.aborted) {
    return;
  }

  let token: string | null;
  try {
    token = await args.getToken();
  } catch {
    args.onError("network");
    return;
  }

  if (token === null) {
    args.onError("unauthorized");
    return;
  }

  if (args.signal?.aborted) {
    return;
  }

  const fetcher = args.fetchImpl ?? globalThis.fetch;
  let response: Response;

  try {
    response = await fetcher(args.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
      },
      body: JSON.stringify({
        message: args.message,
        sessionId: args.sessionId,
        ...(args.bbffId ? { bbffId: args.bbffId } : {}),
      }),
      signal: args.signal,
    });
  } catch (err) {
    if (args.signal?.aborted || isAbortError(err)) {
      return;
    }
    args.onError("network");
    return;
  }

  if (args.signal?.aborted) {
    return;
  }

  if (!response.ok) {
    let kind: BbffStreamErrorKind = "server";
    if (response.status === 401 || response.status === 403) {
      kind = "unauthorized";
    } else if (response.status === 413) {
      kind = "too_large";
    } else if (response.status === 429) {
      kind = "rate_limited";
    } else if (response.status === 404 && (await errorCode(response)) === "persona_not_found") {
      kind = "persona_not_found";
    }
    args.onError(kind, response.status);
    return;
  }

  if (!response.body) {
    args.onError("server", response.status);
    return;
  }

  let doneCalled = false;
  const parser = createNdjsonStreamParser({
    onItem: (content) => {
      args.onItem(content);
    },
    onDone: () => {
      if (!doneCalled) {
        doneCalled = true;
        args.onDone();
      }
    },
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };

  if (args.signal) {
    if (args.signal.aborted) {
      void reader.cancel().catch(() => undefined);
      return;
    }
    args.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      if (args.signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        return;
      }

      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      if (value) {
        parser.push(decoder.decode(value, { stream: true }));
      }
    }

    if (args.signal?.aborted) {
      await reader.cancel().catch(() => undefined);
      return;
    }

    parser.push(decoder.decode());
    parser.end();

    if (!doneCalled && !args.signal?.aborted) {
      doneCalled = true;
      args.onDone();
    }
  } catch (err) {
    if (args.signal?.aborted || isAbortError(err)) {
      await reader.cancel().catch(() => undefined);
      return;
    }
    if (doneCalled) {
      return;
    }
    args.onError("network");
  } finally {
    if (args.signal) {
      args.signal.removeEventListener("abort", onAbort);
    }
    reader.releaseLock?.();
  }
}
