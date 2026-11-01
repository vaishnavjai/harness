/** @jsxImportSource react */
import { useContext, useEffect, useRef } from "react";

import {
  startGatewayTokenSync,
  type GatewayTokenSyncProvider,
} from "../../app/lib/bbff-gateway-sync";
import { getSharedAccessTokenProvider } from "../../app/lib/bbff-session";
import {
  createHarnessServerClient,
  type HarnessServerClient,
} from "../../app/lib/harness-server";
import { BbffAuthContext } from "../domains/cloud/bbff-auth-provider";
import type { BbffAuthStatus } from "../domains/cloud/bbff-auth-state";
import { resolveHarnessConnection } from "./harness-connection";

export type GatewaySyncClient = Pick<
  HarnessServerClient,
  "putGatewaySession" | "deleteGatewaySession"
>;

export type UseBbffGatewayTokenSyncOptions = {
  client?: GatewaySyncClient | null;
  authStatus?: BbffAuthStatus;
  tokenProvider?: GatewayTokenSyncProvider;
  pollMs?: number;
  timeoutMs?: number;
  resolveClient?: () => Promise<GatewaySyncClient | null>;
};

async function resolveDefaultClient(): Promise<GatewaySyncClient | null> {
  try {
    const connection = await resolveHarnessConnection();
    if (!connection.normalizedBaseUrl || !connection.resolvedToken) {
      return null;
    }
    return createHarnessServerClient({
      baseUrl: connection.normalizedBaseUrl,
      token: connection.resolvedToken,
      hostToken: connection.resolvedHostToken || undefined,
    });
  } catch {
    return null;
  }
}

export function useBbffGatewayTokenSync(options?: UseBbffGatewayTokenSyncOptions): void {
  const authContext = useContext(BbffAuthContext);
  const effectiveAuthStatus = options?.authStatus ?? authContext?.status ?? "not_signed_in";
  const overrideClient = options?.client;
  const tokenProvider = options?.tokenProvider;
  const pollMs = options?.pollMs ?? 1000;
  const timeoutMs = options?.timeoutMs ?? 30000;
  const resolveClientFn = options?.resolveClient ?? resolveDefaultClient;
  const sessionClearedRef = useRef(false);

  useEffect(() => {
    if (effectiveAuthStatus !== "signed_in" || overrideClient === null) {
      return;
    }

    sessionClearedRef.current = false;
    const provider = tokenProvider ?? getSharedAccessTokenProvider();

    let unmounted = false;
    const activeTimers = new Set<ReturnType<typeof setTimeout>>();

    function setTrackedTimeout(cb: () => void, ms: number): ReturnType<typeof setTimeout> {
      const timer = setTimeout(() => {
        activeTimers.delete(timer);
        cb();
      }, ms);
      activeTimers.add(timer);
      return timer;
    }

    function clearTrackedTimeout(timer: ReturnType<typeof setTimeout> | null | undefined) {
      if (timer) {
        activeTimers.delete(timer);
        clearTimeout(timer);
      }
    }

    let sharedClientPromise: Promise<GatewaySyncClient> | null = null;

    const getClient = async (): Promise<GatewaySyncClient> => {
      if (overrideClient !== undefined) {
        if (!overrideClient) {
          throw new Error("Client is not available");
        }
        return overrideClient;
      }

      if (sharedClientPromise) {
        return sharedClientPromise;
      }

      sharedClientPromise = new Promise<GatewaySyncClient>((resolve, reject) => {
        let settled = false;
        let pollTimer: ReturnType<typeof setTimeout> | null = null;
        let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

        const cleanupTimers = () => {
          settled = true;
          if (pollTimer) {
            clearTrackedTimeout(pollTimer);
            pollTimer = null;
          }
          if (timeoutTimer) {
            clearTrackedTimeout(timeoutTimer);
            timeoutTimer = null;
          }
        };

        if (unmounted) {
          cleanupTimers();
          sharedClientPromise = null;
          reject(new Error("Sync effect unmounted"));
          return;
        }

        timeoutTimer = setTrackedTimeout(() => {
          if (settled) return;
          cleanupTimers();
          sharedClientPromise = null;
          reject(new Error("Timed out waiting for local server client"));
        }, timeoutMs);

        const poll = async () => {
          if (settled || unmounted) return;
          try {
            const client = await resolveClientFn();
            if (settled || unmounted) return;
            if (client) {
              cleanupTimers();
              resolve(client);
              return;
            }
          } catch {
            // resolveClient error treated as not ready yet
          }
          if (settled || unmounted) return;
          pollTimer = setTrackedTimeout(poll, pollMs);
        };

        void poll();
      });

      return sharedClientPromise;
    };

    const stopSync = startGatewayTokenSync({
      provider,
      putSession: async (accessToken) => {
        sessionClearedRef.current = false;
        const client = await getClient();
        if (unmounted) return;
        await client.putGatewaySession(accessToken);
      },
      deleteSession: async () => {
        sessionClearedRef.current = true;
        const client = await getClient();
        if (unmounted) return;
        await client.deleteGatewaySession();
      },
    });

    return () => {
      unmounted = true;
      for (const timer of activeTimers) {
        clearTimeout(timer);
      }
      activeTimers.clear();
      stopSync();
    };
  }, [effectiveAuthStatus, overrideClient, tokenProvider, pollMs, timeoutMs, resolveClientFn]);

  const prevAuthStatusRef = useRef(effectiveAuthStatus);
  useEffect(() => {
    if (
      prevAuthStatusRef.current === "signed_in" &&
      effectiveAuthStatus !== "signed_in" &&
      !sessionClearedRef.current &&
      overrideClient !== null
    ) {
      sessionClearedRef.current = true;
      const clientPromise =
        overrideClient !== undefined
          ? Promise.resolve(overrideClient)
          : resolveDefaultClient();
      void clientPromise.then((client) => client?.deleteGatewaySession()).catch(() => {});
    }
    prevAuthStatusRef.current = effectiveAuthStatus;
  }, [effectiveAuthStatus, overrideClient]);
}

export function BbffGatewayTokenSync(props?: UseBbffGatewayTokenSyncOptions) {
  useBbffGatewayTokenSync(props);
  return null;
}
