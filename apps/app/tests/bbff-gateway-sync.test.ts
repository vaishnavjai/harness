import { describe, expect, test } from "bun:test";
import {
  startGatewayTokenSync,
  type GatewayTokenSyncProvider,
  type GatewayTokenSyncSession,
} from "../src/app/lib/bbff-gateway-sync";

function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

class FakeProvider implements GatewayTokenSyncProvider {
  private session: GatewayTokenSyncSession | null = null;
  private listeners = new Set<(session: GatewayTokenSyncSession | null) => void>();
  public unsubscribeCount = 0;

  constructor(initialSession: GatewayTokenSyncSession | null = null) {
    this.session = initialSession;
  }

  async getSession(): Promise<GatewayTokenSyncSession | null> {
    return this.session;
  }

  subscribe(cb: (session: GatewayTokenSyncSession | null) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.unsubscribeCount++;
      this.listeners.delete(cb);
    };
  }

  emit(session: GatewayTokenSyncSession | null): void {
    this.session = session;
    for (const listener of Array.from(this.listeners)) {
      listener(session);
    }
  }
}

describe("startGatewayTokenSync", () => {
  test("pushes on start when session is present", async () => {
    const provider = new FakeProvider({ accessToken: "token-start-123" });
    const pushed: string[] = [];
    const putSession = async (token: string) => {
      pushed.push(token);
    };
    const deleteSession = async () => {};

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession });
    await flushPromises();

    expect(pushed).toEqual(["token-start-123"]);
    unsub();
  });

  test("pushes on set when subscriber receives new session", async () => {
    const provider = new FakeProvider(null);
    const pushed: string[] = [];
    const putSession = async (token: string) => {
      pushed.push(token);
    };
    const deleteSession = async () => {};

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession });
    await flushPromises();
    expect(pushed).toEqual([]);

    provider.emit({ accessToken: "token-set-456" });
    await flushPromises();

    expect(pushed).toEqual(["token-set-456"]);
    unsub();
  });

  test("pushes on refresh when session is updated with a refreshed token", async () => {
    const provider = new FakeProvider({ accessToken: "token-initial" });
    const pushed: string[] = [];
    const putSession = async (token: string) => {
      pushed.push(token);
    };
    const deleteSession = async () => {};

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession });
    await flushPromises();
    expect(pushed).toEqual(["token-initial"]);

    provider.emit({ accessToken: "token-refreshed-789" });
    await flushPromises();

    expect(pushed).toEqual(["token-initial", "token-refreshed-789"]);
    unsub();
  });

  test("clears on null when subscriber receives null", async () => {
    const provider = new FakeProvider({ accessToken: "token-signed-in" });
    let cleared = 0;
    const putSession = async () => {};
    const deleteSession = async () => {
      cleared++;
    };

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession });
    await flushPromises();
    expect(cleared).toBe(0);

    provider.emit(null);
    await flushPromises();

    expect(cleared).toBe(1);
    unsub();
  });

  test("retries once after 2 seconds on failure", async () => {
    const provider = new FakeProvider({ accessToken: "token-retry" });
    let attempts = 0;
    const sleepCalls: number[] = [];
    const putSession = async (_token: string) => {
      attempts++;
      if (attempts === 1) {
        throw new Error("transient server error");
      }
    };
    const deleteSession = async () => {};
    const sleep = async (ms: number) => {
      sleepCalls.push(ms);
    };

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession, sleep });
    await flushPromises();

    expect(attempts).toBe(2);
    expect(sleepCalls).toEqual([2000]);
    unsub();
  });

  test("does not throw uncaught or retry more than once when retry also fails", async () => {
    const provider = new FakeProvider({ accessToken: "token-fail" });
    let attempts = 0;
    const sleepCalls: number[] = [];
    const putSession = async (_token: string) => {
      attempts++;
      throw new Error("persistent server error");
    };
    const deleteSession = async () => {};
    const sleep = async (ms: number) => {
      sleepCalls.push(ms);
    };

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession, sleep });
    await flushPromises();

    expect(attempts).toBe(2);
    expect(sleepCalls).toEqual([2000]);
    unsub();
  });

  test("retries deleteSession once on failure", async () => {
    const provider = new FakeProvider({ accessToken: "token-active" });
    let deleteAttempts = 0;
    const sleepCalls: number[] = [];
    const putSession = async () => {};
    const deleteSession = async () => {
      deleteAttempts++;
      if (deleteAttempts === 1) {
        throw new Error("delete transient error");
      }
    };
    const sleep = async (ms: number) => {
      sleepCalls.push(ms);
    };

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession, sleep });
    await flushPromises();

    provider.emit(null);
    await flushPromises();

    expect(deleteAttempts).toBe(2);
    expect(sleepCalls).toEqual([2000]);
    unsub();
  });

  test("unsubscribe function works and stops future events and in-flight retries", async () => {
    const provider = new FakeProvider({ accessToken: "token-1" });
    let attempts = 0;
    let sleepResolve: (() => void) | null = null;
    const putSession = async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("fail first");
      }
    };
    const deleteSession = async () => {};
    const sleep = async () => {
      await new Promise<void>((r) => {
        sleepResolve = r;
      });
    };

    const unsub = startGatewayTokenSync({ provider, putSession, deleteSession, sleep });
    await flushPromises();
    expect(attempts).toBe(1);

    unsub();
    expect(provider.unsubscribeCount).toBe(1);

    sleepResolve?.();
    await flushPromises();

    expect(attempts).toBe(1);

    provider.emit({ accessToken: "token-ignored" });
    await flushPromises();
    expect(attempts).toBe(1);
  });

  test("never logs the token or secrets during success or failure", async () => {
    const secretToken = "very-secret-gateway-token-12345";
    const provider = new FakeProvider({ accessToken: secretToken });
    const logged: string[] = [];

    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;

    console.log = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    console.warn = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));

    try {
      const unsub = startGatewayTokenSync({
        provider,
        putSession: async () => {
          throw new Error("error from server");
        },
        deleteSession: async () => {},
        sleep: async () => {},
      });
      await flushPromises();
      unsub();

      for (const line of logged) {
        expect(line).not.toContain(secretToken);
      }
    } finally {
      console.log = originalLog;
      console.warn = originalWarn;
      console.error = originalError;
    }
  });
});
