import net from "node:net";

export type EgressDecision = { host: string; port: number; allowed: boolean };

export type EgressProxyOptions = {
  isAllowed: (host: string, port: number) => boolean;
  /** Called with host and port only, never a path, query or body. */
  onDecision?: (decision: EgressDecision) => void;
  /** Test seam: where an allowed tunnel is dialled. */
  connect?: (host: string, port: number) => net.Socket;
};

const MAX_HEAD = 16 * 1024;

function reply(socket: net.Socket, status: string) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * A local forward proxy that tunnels `CONNECT host:port` to allowed hosts and
 * refuses everything else. Plain absolute-URI requests are refused: remote
 * traffic is https only.
 */
export async function startEgressProxy(options: EgressProxyOptions): Promise<{ url: string; close: () => Promise<void> }> {
  const dial = options.connect ?? ((host, port) => net.connect(port, host));
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.on("error", () => client.destroy());
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > MAX_HEAD) { client.off("data", onData); reply(client, "400 Bad Request"); }
        return;
      }
      client.off("data", onData);
      client.pause();
      const rest = head.subarray(end + 4);
      const line = head.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "";
      const [method, target, version] = line.split(" ");
      if (!method || !target || !/^HTTP\/1\.[01]$/.test(version ?? "")) return reply(client, "400 Bad Request");
      let host = "";
      let port = 0;
      let tunnel = false;
      if (method === "CONNECT") {
        const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(target);
        if (!match) return reply(client, "400 Bad Request");
        host = (match[1] ?? match[2]!).toLowerCase();
        port = Number(match[3]);
        tunnel = true;
      } else {
        try {
          const url = new URL(target);
          host = url.hostname.toLowerCase();
          port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
        } catch {
          return reply(client, "400 Bad Request");
        }
      }
      const allowed = tunnel && options.isAllowed(host, port);
      options.onDecision?.({ host, port, allowed });
      if (!allowed) return reply(client, "403 Forbidden");
      const upstream = dial(host, port);
      sockets.add(upstream);
      upstream.on("close", () => { sockets.delete(upstream); client.destroy(); });
      upstream.on("error", () => { if (!client.writableEnded) reply(client, "502 Bad Gateway"); });
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (rest.length) upstream.write(rest);
        client.pipe(upstream);
        upstream.pipe(client);
        client.resume();
      });
      client.on("close", () => upstream.destroy());
    };
    client.on("data", onData);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
