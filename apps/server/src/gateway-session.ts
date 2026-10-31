export const BBFF_PROVIDER_ID = "bbff";
export const MAX_GATEWAY_TOKEN_LENGTH = 8192;

export function isValidGatewayAccessToken(token: unknown): token is string {
  return typeof token === "string" && token.trim().length > 0 && token.length <= MAX_GATEWAY_TOKEN_LENGTH;
}

let heldToken: string | null = null;

export const gatewaySession = {
  set(accessToken: string): void {
    if (!isValidGatewayAccessToken(accessToken)) {
      throw new Error("Invalid gateway access token");
    }
    heldToken = accessToken;
  },
  clear(): void {
    heldToken = null;
  },
  get(): string | null {
    return heldToken;
  },
};

export function set(accessToken: string): void {
  gatewaySession.set(accessToken);
}

export function clear(): void {
  gatewaySession.clear();
}

export function get(): string | null {
  return gatewaySession.get();
}
