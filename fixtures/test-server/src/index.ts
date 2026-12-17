import http from "node:http";
import type net from "node:net";

export interface ProbeServerHit {
  timestamp: string;
  correlationId: string | null;
  deviceId: string | null;
  proxyId: string | null;
  remoteAddress: string | null;
}

export interface TestProbeServerHandle {
  port: number;
  url: string;
  hits: ProbeServerHit[];
  close: () => Promise<void>;
}

/**
 * Máy chủ kiểm tra mạng nội bộ (Mục 01 & 07) ghi nhận thời điểm, mã đối chiếu và mã proxy phía máy chủ.
 */
export async function startTestProbeServer(port = 0): Promise<TestProbeServerHandle> {
  const hits: ProbeServerHit[] = [];

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || "/", "http://127.0.0.1");
    const correlationId =
      (req.headers["x-taki-correlation-id"] as string) || parsed.searchParams.get("correlationId");
    const deviceId = (req.headers["x-taki-device-id"] as string) || parsed.searchParams.get("deviceId");
    const proxyId = (req.headers["x-taki-proxy-id"] as string) || null;
    const remoteAddress = req.socket.remoteAddress || null;

    const hit: ProbeServerHit = {
      timestamp: new Date().toISOString(),
      correlationId,
      deviceId,
      proxyId,
      remoteAddress,
    };
    hits.push(hit);

    // Gán IP quan sát giả lập theo proxyId chỉ để phân biệt tuyến trên loopback test lab, hoặc trả remoteAddress thực
    const observedIp =
      proxyId === "qa_a" ? "198.51.100.11" : proxyId === "qa_b" ? "198.51.100.22" : remoteAddress || "127.0.0.1";

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        ...hit,
        observedIp,
      }),
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  const actualPort = (server.address() as net.AddressInfo).port;
  return {
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}/probe`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
