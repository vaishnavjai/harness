import { afterEach, describe, expect, test } from "bun:test";
import net from "node:net";
import { startEgressProxy } from "./egress-proxy.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });

// Sends raw bytes to the proxy and returns everything it answers until it closes.
function talk(proxyUrl: string, bytes: string, after?: (socket: net.Socket) => void): Promise<string> {
  const { hostname, port } = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), hostname, () => socket.write(bytes));
    let out = "";
    socket.on("data", (chunk) => {
      out += chunk.toString("latin1");
      if (after && out.includes("\r\n\r\n")) after(socket);
    });
    socket.on("close", () => resolve(out));
    socket.on("error", reject);
    setTimeout(() => { socket.destroy(); resolve(out); }, 3000);
  });
}

async function echoServer() {
  const server = net.createServer((socket) => socket.on("data", (chunk) => socket.write(Buffer.concat([Buffer.from("echo:"), chunk]))));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return (server.address() as net.AddressInfo).port;
}

describe("egress proxy", () => {
  test("an allowed CONNECT is tunnelled to the connect seam's target", async () => {
    const echoPort = await echoServer();
    const seen: Array<[string, number]> = [];
    const proxy = await startEgressProxy({
      isAllowed: (host) => host === "allowed.gw8.test",
      connect: (host, port) => { seen.push([host, port]); return net.connect(echoPort, "127.0.0.1"); },
    });
    closers.push(proxy.close);
    const reply = await talk(proxy.url, "CONNECT allowed.gw8.test:443 HTTP/1.1\r\nHost: allowed.gw8.test:443\r\n\r\n", (socket) => socket.write("ping"));
    expect(reply).toContain("HTTP/1.1 200");
    expect(reply).toContain("echo:ping");
    expect(seen).toEqual([["allowed.gw8.test", 443]]);
  });

  test("a blocked CONNECT gets 403 and nothing is dialled", async () => {
    let dialled = 0;
    const decisions: unknown[] = [];
    const proxy = await startEgressProxy({
      isAllowed: () => false,
      onDecision: (decision) => decisions.push(decision),
      connect: () => { dialled++; throw new Error("must not dial"); },
    });
    closers.push(proxy.close);
    const reply = await talk(proxy.url, "CONNECT blocked.gw8.test:443 HTTP/1.1\r\n\r\n");
    expect(reply.startsWith("HTTP/1.1 403")).toBe(true);
    expect(dialled).toBe(0);
    expect(decisions).toEqual([{ host: "blocked.gw8.test", port: 443, allowed: false }]);
  });

  test("an absolute-URI plain request gets 403 and only host and port are reported", async () => {
    const decisions: unknown[] = [];
    const proxy = await startEgressProxy({ isAllowed: () => true, onDecision: (d) => decisions.push(d), connect: () => { throw new Error("must not dial"); } });
    closers.push(proxy.close);
    const reply = await talk(proxy.url, "GET http://plain.gw8.test/secret/path?token=s1 HTTP/1.1\r\nHost: plain.gw8.test\r\n\r\n");
    expect(reply.startsWith("HTTP/1.1 403")).toBe(true);
    expect(decisions).toEqual([{ host: "plain.gw8.test", port: 80, allowed: false }]);
    expect(JSON.stringify(decisions)).not.toContain("s1");
  });

  test("garbage gets 400", async () => {
    const proxy = await startEgressProxy({ isAllowed: () => true });
    closers.push(proxy.close);
    expect((await talk(proxy.url, "not a request\r\n\r\n")).startsWith("HTTP/1.1 400")).toBe(true);
  });

  test("close() frees the port", async () => {
    const proxy = await startEgressProxy({ isAllowed: () => true });
    const { hostname, port } = new URL(proxy.url);
    await proxy.close();
    const refused = await new Promise<boolean>((resolve) => {
      const socket = net.connect(Number(port), hostname);
      socket.on("error", () => resolve(true));
      socket.on("connect", () => { socket.destroy(); resolve(false); });
    });
    expect(refused).toBe(true);
  });
});
