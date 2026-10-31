export type NdjsonHandlers = {
  onItem: (content: string) => void;
  onDone: () => void;
  onMalformed?: (line: string) => void;
};

export function createNdjsonStreamParser(handlers: NdjsonHandlers): {
  push(chunk: string): void;
  end(): void;
} {
  let buffer = "";
  let doneCalled = false;

  function processLine(rawLine: string): void {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim().length === 0) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      handlers.onMalformed?.(line);
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return;
    }

    const payload = parsed as Record<string, unknown>;
    if (payload.type === "item") {
      if (!doneCalled && typeof payload.content === "string") {
        handlers.onItem(payload.content);
      }
    } else if (payload.type === "end" || payload.type === "done") {
      if (!doneCalled) {
        doneCalled = true;
        handlers.onDone();
      }
    }
  }

  return {
    push(chunk: string): void {
      buffer += chunk;
      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
        newlineIdx = buffer.indexOf("\n");
      }
    },
    end(): void {
      if (buffer.length > 0) {
        const line = buffer;
        buffer = "";
        processLine(line);
      }
    },
  };
}
