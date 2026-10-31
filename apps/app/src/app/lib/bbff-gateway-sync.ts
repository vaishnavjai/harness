export type GatewayTokenSyncSession = {
  accessToken: string;
};

export type GatewayTokenSyncProvider = {
  getSession: () => Promise<GatewayTokenSyncSession | null>;
  subscribe: (cb: (session: GatewayTokenSyncSession | null) => void) => () => void;
};

export type GatewayTokenSyncOptions = {
  provider: GatewayTokenSyncProvider;
  putSession: (accessToken: string) => Promise<void>;
  deleteSession: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
};

export function startGatewayTokenSync(options: GatewayTokenSyncOptions): () => void {
  const { provider, putSession, deleteSession, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = options;
  let active = true;
  let currentSeq = 0;

  async function runWithRetry(fn: () => Promise<void>, seq: number) {
    try {
      await fn();
    } catch {
      if (!active || seq !== currentSeq) return;
      try {
        await sleep(2000);
        if (!active || seq !== currentSeq) return;
        await fn();
      } catch {
        // Silently swallow retry failure; never log token or error
      }
    }
  }

  function push(token: string) {
    const seq = ++currentSeq;
    void runWithRetry(() => putSession(token), seq);
  }

  function clear() {
    const seq = ++currentSeq;
    void runWithRetry(() => deleteSession(), seq);
  }

  provider
    .getSession()
    .then((session) => {
      if (!active || currentSeq > 0) return;
      if (session?.accessToken) {
        push(session.accessToken);
      }
    })
    .catch(() => {
      // Swallowed
    });

  const unsubscribe = provider.subscribe((session) => {
    if (!active) return;
    if (session?.accessToken) {
      push(session.accessToken);
    } else {
      clear();
    }
  });

  return () => {
    active = false;
    currentSeq++;
    try {
      unsubscribe();
    } catch {
      // Swallowed
    }
  };
}
