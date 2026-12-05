import { createServer, request } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

const hopHeaders = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"];

/** Chromium follows redirects itself. Enforce the origin at the transport boundary
 * so every hop, popup and subresource is subject to the same rule. */
export async function createDiscoveryAuthTransport(origin: string, { allowLoopbackHttpTunnel = false } = {}) {
  const allowed = new URL(origin);
  let blocked = false;
  const sockets = new Set<Socket>();
  function watch(socket: Socket) {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  }
  const server = createServer((incoming, response) => {
    let target: URL | undefined;
    try { target = new URL(incoming.url ?? ""); } catch { /* Reject malformed targets below. */ }
    if (!target || target.origin !== origin || target.protocol !== "http:" || target.username || target.password) {
      blocked = true;
      response.writeHead(403).end();
      return;
    }
    const headers = { ...incoming.headers, host: allowed.host };
    for (const name of [...hopHeaders, ...String(incoming.headers.connection ?? "").split(/\s*,\s*/)]) {
      delete (headers as Record<string, unknown>)[name.toLowerCase()];
    }
    const upstream = request(target, { method: incoming.method, headers, agent: false }, result => {
      const responseHeaders = { ...result.headers };
      for (const name of hopHeaders) delete responseHeaders[name];
      response.writeHead(result.statusCode ?? 502, responseHeaders);
      result.on("error", () => response.destroy());
      result.pipe(response);
    });
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502).end();
      else response.destroy();
    });
    response.once("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  server.on("connection", watch);
  server.on("upgrade", (_request, socket) => { blocked = true; socket.destroy(); });
  server.on("connect", (incoming, tunnel, head) => {
    const port = allowed.port || (allowed.protocol === "https:" ? "443" : "80");
    const authority = `${allowed.hostname}:${port}`;
    // Playwright's API transport tunnels route.fetch even for HTTP. Allow it
    // only for the manually scoped loopback fixture and exact authority.
    const loopback = allowLoopbackHttpTunnel && allowed.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(allowed.hostname);
    if ((!loopback && allowed.protocol !== "https:") || incoming.url !== authority) {
      blocked = true;
      tunnel.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const upstream = connect({ host: allowed.hostname.replace(/^\[|\]$/g, ""), port: Number(port) });
    watch(upstream);
    upstream.once("connect", () => {
      tunnel.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(tunnel);
      tunnel.pipe(upstream);
    });
    upstream.on("error", () => tunnel.destroy());
    tunnel.on("error", () => upstream.destroy());
    tunnel.once("close", () => upstream.destroy());
    upstream.once("close", () => tunnel.destroy());
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    blocked: () => blocked,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
