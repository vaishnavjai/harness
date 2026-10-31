import { createGatewayAuthPlugin } from "./harness-gateway-auth-core.js";
import { takeEngineSecret } from "./engine-secret.js";

takeEngineSecret();

export default async function harnessGatewayAuth() {
  return createGatewayAuthPlugin({
    serverUrl: String(process.env.HARNESS_SERVER_URL || ""),
    secret: takeEngineSecret(),
  })();
}
