import http from "node:http";
import net from "node:net";

export interface ProxyLogEntry {
  timestamp: string;
  proxyId: string;
  method: string;
  url: string;
  correlationId: string | null;
  deviceId: string | null;
}

export interface TestProxyHandle {
  proxyId: string;
  port: number;
  logs: ProxyLogEntry[];
  close: () => Promise<void>;
}

/**
 * Proxy HTTP/HTTPS CONNECT thử nghiệm cho phòng lab Mục 01 (`qa_a:18081`, `qa_b:18082`).
 * Ghi log mọi yêu cầu kèm mã đối chiếu và gắn header `X-Taki-Proxy-Id` cho HTTP để kiểm chứng hai chiều.
 */
export async function startTestProxy(proxyId: string, port: number): Promise<TestProxyHandle> {
  const logs: ProxyLogEntry[] = [];

  const server = http.createServer((clientReq, clientRes) => {
    const correlationId = (clientReq.headers["x-taki-correlation-id"] as string) || null;
    const deviceId = (clientReq.headers["x-taki-device-id"] as string) || null;
    const targetUrl = clientReq.url || "/";

    logs.push({
      timestamp: new Date().toISOString(),
      proxyId,
      method: clientReq.method || "GET",
      url: targetUrl,
      correlationId,
      deviceId,
    });

    try {
      const parsed = new URL(targetUrl);
      const upstreamReq = http.request(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port || 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: clientReq.method,
          headers: {
            ...clientReq.headers,
            "x-taki-proxy-id": proxyId,
          },
        },
        (upstreamRes) => {
          clientRes.writeHead(upstreamRes.statusCode || 502, {
            ...upstreamRes.headers,
            "x-taki-proxy-id": proxyId,
          });
          upstreamRes.pipe(clientRes);
        },
      );
      upstreamReq.on("error", (err) => {
        clientRes.writeHead(502, { "Content-Type": "application/json" });
        clientRes.end(JSON.stringify({ error: err.message, proxyId }));
      });
      clientReq.pipe(upstreamReq);
    } catch (err) {
      clientRes.writeHead(400, { "Content-Type": "application/json" });
      clientRes.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });

  // Hỗ trợ HTTPS CONNECT không giải mã nội dung (Mục 07)
  server.on("connect", (req, clientSocket, head) => {
    const [host, portStr] = (req.url || "").split(":");
    logs.push({
      timestamp: new Date().toISOString(),
      proxyId,
      method: "CONNECT",
      url: req.url || "",
      correlationId: (req.headers["x-taki-correlation-id"] as string) || null,
      deviceId: (req.headers["x-taki-device-id"] as string) || null,
    });

    const upstream = net.connect(Number(portStr || 443), host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.end());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  const actualPort = (server.address() as net.AddressInfo).port;
  return {
    proxyId,
    port: actualPort,
    logs,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
