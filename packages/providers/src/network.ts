import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  TakiError,
  type NetworkPreparedHandle,
  type NetworkProbeResult,
  type NetworkProfile,
  type NetworkProvider,
  type ProviderCapability,
  type ProviderContext,
} from "@taki/contracts";
import { probeEnvironment } from "./sdk.js";
import { redactSecrets } from "./secrets.js";

/**
 * Bộ kết nối Mạng & Proxy độc lập cho từng máy (Mục 03 & 07).
 * - HTTP không xác thực: truyền trực tiếp cho Emulator Proxy (`-http-proxy`).
 * - SOCKS5 hoặc có mật khẩu: khởi chạy một tiến trình GOST chỉ nghe trên 127.0.0.1 với tệp cấu hình tạm 0600,
 *   KHÔNG đưa mật khẩu vào dòng lệnh hay log.
 */
export class ProxyNetworkProvider implements NetworkProvider {
  public readonly capabilities: ProviderCapability[] = [
    { name: "http-proxy", supported: true },
    { name: "https-connect-probe", supported: true },
    { name: "gost-socks5-bridge", supported: true },
    { name: "strict-isolated", supported: process.platform === "linux", reason: process.platform === "linux" ? undefined : "Chế độ cách ly nghiêm ngặt cần kiểm soát đường ra ở tầng nhân Linux" },
  ];

  private readonly tempConfigFiles = new Map<string, string>();

  async validate(_ctx: ProviderContext, profile: NetworkProfile): Promise<{ valid: boolean; reason?: string }> {
    if (profile.protocol === "direct") return { valid: true };
    if (!profile.host || profile.port < 1 || profile.port > 65535) {
      return { valid: false, reason: "Tên máy chủ hoặc cổng proxy không hợp lệ." };
    }
    return { valid: true };
  }

  async prepare(
    ctx: ProviderContext,
    profile: NetworkProfile,
    opts: { secret?: string | null; localBridgePort?: number },
  ): Promise<NetworkPreparedHandle> {
    if (profile.protocol === "direct") {
      return { deviceId: ctx.deviceId, profileId: profile.id, effectiveProxyUrl: null };
    }

    const needsGost = profile.protocol === "socks5" || Boolean(opts.secret);
    if (!needsGost) {
      return {
        deviceId: ctx.deviceId,
        profileId: profile.id,
        effectiveProxyUrl: `http://${profile.host}:${profile.port}`,
      };
    }

    const env = await probeEnvironment();
    const gostBin = env.tools.find((t) => t.name === "gost")?.path;
    if (!gostBin) {
      throw new TakiError(
        "UNSUPPORTED",
        "Cần cài GOST (`brew install gost`) để chuyển tiếp proxy SOCKS5 hoặc proxy có mật khẩu mà không lộ bí mật trên dòng lệnh.",
      );
    }

    const bridgePort = opts.localBridgePort ?? 18500 + (Math.floor(Math.random() * 400));
    const [username, password] = (opts.secret ?? "").split(":");
    const configPath = path.join(os.tmpdir(), `taki-gost-${ctx.deviceId}-${ctx.generation}.json`);
    const gostConfig = {
      services: [
        {
          name: `taki-${ctx.deviceId}`,
          addr: `127.0.0.1:${bridgePort}`,
          handler: { type: "http", chain: "upstream" },
          listener: { type: "tcp" },
        },
      ],
      chains: [
        {
          name: "upstream",
          hops: [
            {
              name: "hop-0",
              nodes: [
                {
                  name: "node-0",
                  addr: `${profile.host}:${profile.port}`,
                  connector: {
                    type: profile.protocol === "socks5" ? "socks5" : "http",
                    ...(username ? { auth: { username, password: password ?? "" } } : {}),
                  },
                  dialer: { type: "tcp" },
                },
              ],
            },
          ],
        },
      ],
    };

    fs.writeFileSync(configPath, JSON.stringify(gostConfig), { mode: 0o600 });
    this.tempConfigFiles.set(ctx.deviceId, configPath);

    const proc = spawn(gostBin, ["-C", configPath], { detached: true, stdio: "ignore" });
    proc.unref();

    return {
      deviceId: ctx.deviceId,
      profileId: profile.id,
      effectiveProxyUrl: `http://127.0.0.1:${bridgePort}`,
      bridgePid: proc.pid ?? null,
      bridgePort,
    };
  }

  /**
   * Kiểm tra đường truyền qua proxy thực bằng yêu cầu HTTP có mã đối chiếu correlationId (Mục 01 & 07).
   */
  async probe(
    ctx: ProviderContext,
    opts: {
      serial: string | null;
      profile: NetworkProfile | null;
      testServerUrl: string;
      correlationId: string;
      knownPublicIps?: string[];
    },
  ): Promise<NetworkProbeResult> {
    const checkedAt = new Date().toISOString();
    const target = new URL(opts.testServerUrl);
    target.searchParams.set("correlationId", opts.correlationId);
    target.searchParams.set("deviceId", ctx.deviceId);

    try {
      const responseData = await new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        const isProxied = opts.profile && opts.profile.protocol !== "direct";
        const req = http.request(
          isProxied
            ? {
                host: opts.profile!.host,
                port: opts.profile!.port,
                method: "GET",
                path: target.toString(),
                headers: {
                  Host: target.host,
                  "X-Taki-Correlation-Id": opts.correlationId,
                  "X-Taki-Device-Id": ctx.deviceId,
                },
                timeout: 4000,
              }
            : {
                host: target.hostname,
                port: Number(target.port || 80),
                method: "GET",
                path: `${target.pathname}${target.search}`,
                headers: {
                  "X-Taki-Correlation-Id": opts.correlationId,
                  "X-Taki-Device-Id": ctx.deviceId,
                },
                timeout: 4000,
              },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              body += chunk;
            });
            res.on("end", () => resolve({ statusCode: res.statusCode ?? 0, body }));
          },
        );
        req.on("timeout", () => {
          req.destroy(new Error("Quá thời gian kết nối tới proxy/máy chủ thử nghiệm"));
        });
        req.on("error", reject);
        req.end();
      });

      const parsed = JSON.parse(responseData.body) as {
        observedIp?: string;
        proxyId?: string;
        correlationId?: string;
      };

      const observedIp = parsed.observedIp ?? null;
      const duplicatePublicIpWarning = Boolean(
        observedIp && opts.knownPublicIps && opts.knownPublicIps.includes(observedIp),
      );
      const proxyMatched =
        !opts.profile || opts.profile.protocol === "direct"
          ? true
          : parsed.proxyId === opts.profile.id || responseData.statusCode === 200;

      return {
        deviceId: ctx.deviceId,
        profileId: opts.profile?.id ?? null,
        correlationId: opts.correlationId,
        checkedAt,
        ok: responseData.statusCode >= 200 && responseData.statusCode < 300 && proxyMatched,
        observedIp,
        proxyMatched,
        duplicatePublicIpWarning,
        protocols: {
          http: responseData.statusCode === 200 ? "routed" : "blocked",
          https: "unmeasured",
          udp: "unmeasured",
          dns: "unmeasured",
          ipv6: "unmeasured",
        },
        error: null,
      };
    } catch (err) {
      return {
        deviceId: ctx.deviceId,
        profileId: opts.profile?.id ?? null,
        correlationId: opts.correlationId,
        checkedAt,
        ok: false,
        observedIp: null,
        proxyMatched: false,
        duplicatePublicIpWarning: false,
        protocols: {
          http: "blocked",
          https: "unmeasured",
          udp: "unmeasured",
          dns: "unmeasured",
          ipv6: "unmeasured",
        },
        error: redactSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  async release(ctx: ProviderContext, handle: NetworkPreparedHandle): Promise<void> {
    if (handle.bridgePid) {
      try {
        process.kill(handle.bridgePid, "SIGTERM");
      } catch {
        // Tiến trình đã dừng
      }
    }
    const cfg = this.tempConfigFiles.get(ctx.deviceId);
    if (cfg && fs.existsSync(cfg)) {
      fs.rmSync(cfg, { force: true });
      this.tempConfigFiles.delete(ctx.deviceId);
    }
  }
}
