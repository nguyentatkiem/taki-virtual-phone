import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import {
  TakiError,
  type AutomationPlan,
  type DeviceSpec,
  type NetworkPreparedHandle,
  type NetworkProfile,
  type ProviderContext,
  type TouchInputRequest,
} from "@taki/contracts";
import {
  AppiumAutomationProvider,
  AvdRuntimeProvider,
  HybridSecretStore,
  ProxyNetworkProvider,
  ScrcpyDisplayProvider,
  execSafe,
  probeEnvironment,
} from "@taki/providers";

export interface WorkerServerOptions {
  workerId?: string;
  host?: string;
  port?: number;
  controlUrl?: string;
  workerToken?: string;
  dataDir?: string;
  logger?: boolean;
}

export async function buildWorkerServer(opts: WorkerServerOptions = {}): Promise<{
  app: FastifyInstance;
  workerId: string;
  registerWithControl: () => Promise<void>;
  sendHeartbeat: () => Promise<void>;
}> {
  const workerId = opts.workerId ?? process.env.TAKI_WORKER_ID ?? "worker-mac-local";
  const host = opts.host ?? process.env.TAKI_WORKER_HOST ?? "127.0.0.1";
  const port = opts.port ?? Number(process.env.TAKI_WORKER_PORT || 4020);
  const controlUrl = (opts.controlUrl ?? process.env.TAKI_CONTROL_URL ?? "http://127.0.0.1:4010").replace(/\/$/, "");
  const workerToken = opts.workerToken ?? process.env.TAKI_WORKER_TOKEN ?? "local-dev-worker-token";
  const dataDir = opts.dataDir ?? path.resolve(process.cwd(), "data");

  const runtime = new AvdRuntimeProvider();
  const display = new ScrcpyDisplayProvider();
  const network = new ProxyNetworkProvider();
  const automation = new AppiumAutomationProvider();
  const secrets = new HybridSecretStore(dataDir);

  const activeSessions = new Map<
    string,
    {
      generation: number;
      serial: string | null;
      pid: number | null;
      networkHandle: NetworkPreparedHandle | null;
    }
  >();

  // Cache khung hình ngắn hạn (250ms) và chống gọi chồng chéo cho từng serial khi xem nhiều màn hình cùng lúc
  const frameCache = new Map<string, { png: Buffer; at: number }>();
  const frameInflight = new Map<string, Promise<Buffer>>();
  let cachedAdbPath: string | null = null;

  async function resolveAdbBin(): Promise<string> {
    if (cachedAdbPath && fs.existsSync(cachedAdbPath)) return cachedAdbPath;
    const env = await probeEnvironment();
    const bin = env.tools.find((t) => t.name === "adb")?.path;
    if (!bin) throw new TakiError("WORKER_UNAVAILABLE", "Chưa tìm thấy adb trên worker.");
    cachedAdbPath = bin;
    return bin;
  }

  async function captureFramePng(serial: string): Promise<Buffer> {
    const cached = frameCache.get(serial);
    if (cached && Date.now() - cached.at < 140) return cached.png;
    const inflight = frameInflight.get(serial);
    if (inflight) return inflight;

    const task = (async () => {
      const adbBin = await resolveAdbBin();
      const png = await new Promise<Buffer>((resolve, reject) => {
        execFile(
          adbBin,
          ["-s", serial, "exec-out", "screencap", "-p"],
          { encoding: "buffer", maxBuffer: 15 * 1024 * 1024, timeout: 6000 },
          (err, stdout) => {
            if (err) return reject(err);
            if (!stdout || stdout.length < 100) return reject(new Error("Khung hình rỗng"));
            resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
          },
        );
      });
      frameCache.set(serial, { png, at: Date.now() });
      return png;
    })().finally(() => {
      frameInflight.delete(serial);
    });

    frameInflight.set(serial, task);
    return task;
  }

  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 160 * 1024 * 1024 });

  app.addHook("onRequest", async (req, reply) => {
    if (req.url === "/internal/health") return;
    if (req.headers["x-worker-token"] !== workerToken) {
      return reply.status(403).send({
        code: "FORBIDDEN",
        message: "Thiếu hoặc sai x-worker-token khi gọi worker nội bộ.",
        requestId: String(req.headers["x-request-id"] || "unknown"),
        retryable: false,
      });
    }
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    const requestId = String(req.headers["x-request-id"] || `req_${crypto.randomBytes(4).toString("hex")}`);
    if (err instanceof TakiError) {
      return reply.status(err.statusCode).send(err.toApiError(requestId));
    }
    const te = new TakiError("INTERNAL_ERROR", err instanceof Error ? err.message : String(err));
    return reply.status(500).send(te.toApiError(requestId));
  });

  function makeCtx(deviceId: string, generation: number, requestId: string, timeoutMs = 90000): ProviderContext {
    return {
      deviceId,
      workerId,
      generation,
      requestId,
      deadlineMs: Date.now() + timeoutMs,
    };
  }

  app.get("/internal/health", async () => {
    const env = await probeEnvironment();
    return {
      status: "ok",
      workerId,
      platform: process.platform === "linux" ? "linux-avd" : "mac-avd",
      activeDeviceCount: activeSessions.size,
      readyForMacAvd: env.readyForMacAvd,
      timestamp: new Date().toISOString(),
    };
  });

  app.post("/internal/runtime/start", async (req) => {
    const body = req.body as {
      deviceId: string;
      runtimeName: string;
      dataPath: string;
      generation: number;
      consolePort: number;
      spec: DeviceSpec;
      networkProfile?: NetworkProfile | null;
    };
    const requestId = String(req.headers["x-request-id"] || `req_${crypto.randomBytes(4).toString("hex")}`);
    const ctx = makeCtx(body.deviceId, body.generation, requestId, 120000);

    let netHandle: NetworkPreparedHandle | null = null;
    if (body.networkProfile) {
      const secret = body.networkProfile.secretRef
        ? await secrets.getSecret(body.networkProfile.secretRef)
        : null;
      netHandle = await network.prepare(ctx, body.networkProfile, { secret });
    }

    try {
      const res = await runtime.start(ctx, {
        runtimeName: body.runtimeName,
        dataPath: body.dataPath,
        consolePort: body.consolePort,
        proxyUrl: netHandle?.effectiveProxyUrl ?? null,
        spec: body.spec,
      });

      activeSessions.set(body.deviceId, {
        generation: body.generation,
        serial: res.serial,
        pid: res.pid,
        networkHandle: netHandle,
      });

      return res;
    } catch (err) {
      if (netHandle) await network.release(ctx, netHandle);
      throw err;
    }
  });

  app.post("/internal/runtime/stop", async (req) => {
    const body = req.body as { deviceId: string; serial?: string | null; generation?: number };
    const requestId = String(req.headers["x-request-id"] || `req_${crypto.randomBytes(4).toString("hex")}`);
    const existing = activeSessions.get(body.deviceId);
    const ctx = makeCtx(body.deviceId, body.generation ?? existing?.generation ?? 0, requestId, 20000);

    await display.close(ctx);
    const res = await runtime.stop(ctx, body.serial ?? existing?.serial ?? null, existing?.pid ?? null);
    if (existing?.networkHandle) {
      await network.release(ctx, existing.networkHandle);
    }
    activeSessions.delete(body.deviceId);
    return res;
  });

  app.post("/internal/display/open", async (req) => {
    const body = req.body as { deviceId: string; serial: string; windowTitle: string; generation: number };
    const requestId = String(req.headers["x-request-id"] || `req_${crypto.randomBytes(4).toString("hex")}`);
    return display.open(makeCtx(body.deviceId, body.generation, requestId), body.serial, body.windowTitle);
  });

  app.get("/internal/display/frame", async (req, reply) => {
    const q = req.query as { serial?: string };
    if (!q.serial) {
      throw new TakiError("VALIDATION_ERROR", "Thiếu tham số serial để lấy khung hình.");
    }
    const png = await captureFramePng(q.serial);
    return reply
      .header("Content-Type", "image/png")
      .header("Cache-Control", "no-store")
      .send(png);
  });

  // Luồng khung hình liên tục multipart/x-mixed-replace (không cần JS polling, mượt và không nháy)
  app.get("/internal/display/stream", async (req, reply) => {
    const q = req.query as { serial?: string; fps?: string };
    if (!q.serial) {
      throw new TakiError("VALIDATION_ERROR", "Thiếu tham số serial để mở luồng hình ảnh.");
    }
    const serial = q.serial;
    const fps = Math.max(1, Math.min(8, Number(q.fps || 4)));
    const intervalMs = Math.round(1000 / fps);
    const boundary = "taki-frame";

    reply.raw.writeHead(200, {
      "Content-Type": `multipart/x-mixed-replace; boundary=${boundary}`,
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Connection: "keep-alive",
      Pragma: "no-cache",
    });

    let closed = false;
    req.raw.on("close", () => {
      closed = true;
    });

    while (!closed) {
      const started = Date.now();
      try {
        const png = await captureFramePng(serial);
        if (closed) break;
        reply.raw.write(
          `--${boundary}\r\nContent-Type: image/png\r\nContent-Length: ${png.length}\r\n\r\n`,
        );
        reply.raw.write(png);
        reply.raw.write("\r\n");
      } catch {
        // Bỏ qua khung lỗi tạm thời khi thiết bị đang xoay/khởi động
      }
      const elapsed = Date.now() - started;
      const wait = Math.max(40, intervalMs - elapsed);
      await new Promise((r) => setTimeout(r, wait));
    }

    reply.raw.end();
    return reply;
  });

  app.post("/internal/display/input", async (req) => {
    const body = req.body as {
      deviceId: string;
      serial: string;
      generation: number;
      input: TouchInputRequest;
      screenSize: { width: number; height: number };
    };
    const requestId = String(req.headers["x-request-id"] || `req_${crypto.randomBytes(4).toString("hex")}`);
    const existing = activeSessions.get(body.deviceId);
    if (existing && existing.generation !== body.generation) {
      throw new TakiError("STALE_GENERATION", "Từ chối lệnh điều khiển từ phiên chạy cũ trên worker.");
    }
    return display.input(makeCtx(body.deviceId, body.generation, requestId), body.serial, body.input, body.screenSize);
  });

  app.post("/internal/automation/run", async (req) => {
    const body = req.body as {
      deviceId: string;
      serial: string;
      generation: number;
      systemPort: number;
      plan: AutomationPlan;
    };
    const requestId = String(req.headers["x-request-id"] || `req_${crypto.randomBytes(4).toString("hex")}`);
    const ctx = makeCtx(body.deviceId, body.generation, requestId, body.plan.timeoutSec * 1000);
    const session = await automation.createSession(ctx, {
      serial: body.serial,
      systemPort: body.systemPort,
      appPackage: body.plan.allowedPackages[0] || "vn.taki.sampleapp",
    });

    const results = [];
    try {
      for (let i = 0; i < body.plan.steps.length; i += 1) {
        const stepRes = await automation.runStep(ctx, session, i, body.plan.steps[i]);
        results.push(stepRes);
        if (!stepRes.ok) break;
      }
    } finally {
      await automation.dispose(ctx, session);
    }

    return {
      ok: results.every((r) => r.ok),
      steps: results,
    };
  });

  // --- ĐỐI SOÁT TIẾN TRÌNH THỰC (Mục 01 & 05) ---
  app.post("/internal/reconcile", async () => {
    const env = await probeEnvironment();
    const adbBin = env.tools.find((t) => t.name === "adb")?.path;
    const liveSerials: string[] = [];
    if (adbBin) {
      try {
        const { stdout } = await execSafe(adbBin, ["devices"], 4000);
        for (const line of stdout.split("\n").slice(1)) {
          const [serial, status] = line.trim().split(/\s+/);
          if (serial && status === "device") liveSerials.push(serial);
        }
      } catch {
        // Không gọi được adb
      }
    }
    return { workerId, liveSerials, trackedDevices: Array.from(activeSessions.keys()) };
  });

  // --- QUẢN LÝ APK, TỆP & CLIPBOARD THEO SERIAL (Mục 06 & 08 Màn hình 07) ---
  app.post("/internal/apps/action", async (req) => {
    const body = req.body as {
      serial: string;
      action: "install" | "launch" | "uninstall";
      apkPath?: string;
      packageName?: string;
    };
    const env = await probeEnvironment();
    const adbBin = env.tools.find((t) => t.name === "adb")?.path;
    if (!adbBin) {
      throw new TakiError("WORKER_UNAVAILABLE", "Chưa tìm thấy adb trên worker để thao tác APK.");
    }
    if (body.action === "install") {
      if (!body.apkPath || !fs.existsSync(body.apkPath)) {
        throw new TakiError("VALIDATION_ERROR", "Đường dẫn tệp APK không tồn tại.");
      }
      const { stdout } = await execSafe(adbBin, ["-s", body.serial, "install", "-r", body.apkPath], 60000);
      return { ok: true, output: stdout.trim() };
    }
    if (body.action === "launch") {
      if (!body.packageName) throw new TakiError("VALIDATION_ERROR", "Thiếu tên gói ứng dụng (packageName).");
      const { stdout } = await execSafe(
        adbBin,
        ["-s", body.serial, "shell", "monkey", "-p", body.packageName, "-c", "android.intent.category.LAUNCHER", "1"],
        10000,
      );
      return { ok: true, output: stdout.trim() };
    }
    if (body.action === "uninstall") {
      if (!body.packageName) throw new TakiError("VALIDATION_ERROR", "Thiếu tên gói ứng dụng cần gỡ.");
      const { stdout } = await execSafe(adbBin, ["-s", body.serial, "uninstall", body.packageName], 20000);
      return { ok: true, output: stdout.trim() };
    }
    throw new TakiError("VALIDATION_ERROR", "Hành động ứng dụng không hợp lệ.");
  });

  app.post("/internal/files/transfer", async (req) => {
    const body = req.body as {
      serial: string;
      direction: "push" | "pull";
      localPath: string;
      remotePath: string;
    };
    // Giới hạn thư mục đích an toàn trên thiết bị Android (Mục 06)
    const allowedPrefixes = ["/sdcard/Download/", "/data/local/tmp/taki/"];
    if (!allowedPrefixes.some((p) => body.remotePath.startsWith(p))) {
      throw new TakiError(
        "VALIDATION_ERROR",
        `Đường dẫn trên máy ảo phải nằm trong thư mục cho phép: ${allowedPrefixes.join(", ")}`,
      );
    }
    const env = await probeEnvironment();
    const adbBin = env.tools.find((t) => t.name === "adb")?.path;
    if (!adbBin) {
      throw new TakiError("WORKER_UNAVAILABLE", "Chưa tìm thấy adb trên worker để truyền tệp.");
    }
    if (body.direction === "push") {
      if (!fs.existsSync(body.localPath)) throw new TakiError("NOT_FOUND", "Không tìm thấy tệp cục bộ để tải lên.");
      const stat = fs.statSync(body.localPath);
      if (stat.size > 100 * 1024 * 1024) {
        throw new TakiError("VALIDATION_ERROR", "Kích thước tệp vượt quá giới hạn an toàn 100 MB.");
      }
      const { stdout } = await execSafe(adbBin, ["-s", body.serial, "push", body.localPath, body.remotePath], 60000);
      return { ok: true, bytes: stat.size, output: stdout.trim() };
    }
    const { stdout } = await execSafe(adbBin, ["-s", body.serial, "pull", body.remotePath, body.localPath], 60000);
    return { ok: true, output: stdout.trim() };
  });

  app.post("/internal/clipboard/sync", async (req) => {
    const body = req.body as { serial: string; text: string };
    const env = await probeEnvironment();
    const adbBin = env.tools.find((t) => t.name === "adb")?.path;
    if (!adbBin) {
      throw new TakiError("WORKER_UNAVAILABLE", "Chưa tìm thấy adb trên worker để đồng bộ clipboard.");
    }
    const encoded = Buffer.from(body.text, "utf8").toString("base64");
    await execSafe(
      adbBin,
      ["-s", body.serial, "shell", "am", "broadcast", "-a", "vn.taki.CLIPBOARD_SET_B64", "--es", "text_b64", encoded],
      5000,
    );
    return { ok: true, syncedBytes: Buffer.byteLength(body.text, "utf8") };
  });

  // --- MÔ PHỎNG MÔI TRƯỜNG CHUẨN ANDROID SDK (GPS, MẠNG, PIN, XOAY MÀN HÌNH) ---
  app.post("/internal/env/apply", async (req) => {
    const body = req.body as {
      serial: string;
      gps?: { lat: number; lon: number };
      networkSpeed?: "full" | "lte" | "umts" | "edge" | "gsm";
      batteryLevel?: number;
      batteryCharging?: boolean;
      orientation?: "portrait" | "landscape";
    };
    const adbBin = await resolveAdbBin();
    const applied: string[] = [];

    if (body.gps && Number.isFinite(body.gps.lat) && Number.isFinite(body.gps.lon)) {
      // Android Emulator `emu geo fix <longitude> <latitude>`
      await execSafe(adbBin, ["-s", body.serial, "emu", "geo", "fix", String(body.gps.lon), String(body.gps.lat)], 5000);
      applied.push(`gps(${body.gps.lat},${body.gps.lon})`);
    }
    if (body.networkSpeed) {
      await execSafe(adbBin, ["-s", body.serial, "emu", "network", "speed", body.networkSpeed], 5000);
      applied.push(`net(${body.networkSpeed})`);
    }
    if (typeof body.batteryLevel === "number") {
      const clamped = Math.max(1, Math.min(100, Math.round(body.batteryLevel)));
      await execSafe(adbBin, ["-s", body.serial, "emu", "power", "capacity", String(clamped)], 5000);
      applied.push(`battery(${clamped}%)`);
    }
    if (typeof body.batteryCharging === "boolean") {
      await execSafe(
        adbBin,
        ["-s", body.serial, "emu", "power", "status", body.batteryCharging ? "charging" : "discharging"],
        5000,
      );
      applied.push(body.batteryCharging ? "charging" : "discharging");
    }
    if (body.orientation) {
      await execSafe(adbBin, ["-s", body.serial, "shell", "settings", "put", "system", "accelerometer_rotation", "0"], 5000);
      await execSafe(
        adbBin,
        ["-s", body.serial, "shell", "settings", "put", "system", "user_rotation", body.orientation === "landscape" ? "1" : "0"],
        5000,
      );
      applied.push(`orientation(${body.orientation})`);
    }

    // Xóa cache khung hình để màn hình cập nhật ngay
    frameCache.delete(body.serial);
    return { ok: true, applied };
  });

  // --- QUÉT ĐIỆN THOẠI ANDROID THẬT CẮM USB (USB REAL DEVICE FARM) ---
  app.get("/internal/usb/discover", async () => {
    const adbBin = await resolveAdbBin();
    const { stdout } = await execSafe(adbBin, ["devices", "-l"], 5000);
    const devices: Array<{ serial: string; model: string; product: string; transportId: string }> = [];
    for (const line of stdout.split("\n").slice(1)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("emulator-")) continue;
      const parts = trimmed.split(/\s+/);
      const serial = parts[0];
      const status = parts[1];
      if (!serial || status !== "device") continue;
      const modelMatch = trimmed.match(/model:([^\s]+)/);
      const productMatch = trimmed.match(/product:([^\s]+)/);
      const transportMatch = trimmed.match(/transport_id:([^\s]+)/);
      devices.push({
        serial,
        model: modelMatch?.[1] || "Android-USB",
        product: productMatch?.[1] || "usb-device",
        transportId: transportMatch?.[1] || "",
      });
    }
    return { workerId, devices };
  });

  // --- MÔ PHỎNG CUỘC GỌI ĐẾN & SMS OTP CHUẨN ANDROID EMULATOR (CHO QA) ---
  app.post("/internal/telephony/simulate", async (req) => {
    const body = req.body as {
      serial: string;
      kind: "call" | "cancel_call" | "sms";
      phoneNumber: string;
      message?: string;
    };
    const adbBin = await resolveAdbBin();
    const cleanPhone = (body.phoneNumber || "0901234567").replace(/[^0-9+]/g, "");
    if (body.kind === "call") {
      await execSafe(adbBin, ["-s", body.serial, "emu", "gsm", "call", cleanPhone], 5000);
      return { ok: true, action: `incoming_call:${cleanPhone}` };
    }
    if (body.kind === "cancel_call") {
      await execSafe(adbBin, ["-s", body.serial, "emu", "gsm", "cancel", cleanPhone], 5000);
      return { ok: true, action: `cancel_call:${cleanPhone}` };
    }
    if (body.kind === "sms") {
      const msg = (body.message || "Ma OTP TAKI cua ban la 482910").slice(0, 200);
      await execSafe(adbBin, ["-s", body.serial, "emu", "sms", "send", cleanPhone, msg], 5000);
      return { ok: true, action: `sms:${cleanPhone}` };
    }
    throw new TakiError("VALIDATION_ERROR", "Loại mô phỏng viễn thông không hợp lệ.");
  });

  // --- KẾT NỐI ĐIỆN THOẠI ANDROID THẬT QUA WI-FI ADB (WIRELESS DEBUGGING) ---
  app.post("/internal/wifi/connect", async (req) => {
    const body = req.body as { address?: string };
    const addr = (body.address || "").trim();
    if (!/^[0-9a-zA-Z.-]+:[0-9]{2,5}$/.test(addr)) {
      throw new TakiError("VALIDATION_ERROR", "Địa chỉ Wi-Fi ADB phải có dạng ip:port (ví dụ 192.168.1.50:5555).");
    }
    const adbBin = await resolveAdbBin();
    const { stdout } = await execSafe(adbBin, ["connect", addr], 8000);
    const ok = /connected to/i.test(stdout);
    if (!ok) {
      throw new TakiError("WORKER_UNAVAILABLE", `Không kết nối được tới ${addr}: ${stdout.trim()}`);
    }
    let model = "Android-WiFi";
    try {
      const m = await execSafe(adbBin, ["-s", addr, "shell", "getprop", "ro.product.model"], 4000);
      if (m.stdout.trim()) model = m.stdout.trim();
    } catch {
      // giữ tên mặc định
    }
    return { ok: true, serial: addr, model, output: stdout.trim() };
  });

  // --- CẢM BIẾN & VÂN TAY SINH TRẮC HỌC CHUẨN ANDROID SDK (CHO QA) ---
  app.post("/internal/sensors/apply", async (req) => {
    const body = req.body as {
      serial: string;
      lightLux?: number;
      proximityCm?: number;
      shake?: boolean;
      fingerprintId?: number;
    };
    const adbBin = await resolveAdbBin();
    const applied: string[] = [];

    if (typeof body.lightLux === "number") {
      await execSafe(adbBin, ["-s", body.serial, "emu", "sensor", "set", "light", String(body.lightLux)], 5000);
      applied.push(`light(${body.lightLux}lux)`);
    }
    if (typeof body.proximityCm === "number") {
      await execSafe(adbBin, ["-s", body.serial, "emu", "sensor", "set", "proximity", String(body.proximityCm)], 5000);
      applied.push(`proximity(${body.proximityCm}cm)`);
    }
    if (body.shake) {
      await execSafe(adbBin, ["-s", body.serial, "emu", "sensor", "set", "acceleration", "12:15:9.8"], 5000);
      await execSafe(adbBin, ["-s", body.serial, "emu", "sensor", "set", "acceleration", "0:9.81:0"], 5000);
      applied.push("shake");
    }
    if (typeof body.fingerprintId === "number") {
      await execSafe(adbBin, ["-s", body.serial, "emu", "finger", "touch", String(body.fingerprintId)], 5000);
      applied.push(`fingerprint(#${body.fingerprintId})`);
    }
    frameCache.delete(body.serial);
    return { ok: true, applied };
  });

  // --- GHI HÌNH MÀN HÌNH THẬT RA TỆP MP4 (Mục 08 Màn hình 05) ---
  app.post("/internal/display/record", async (req, reply) => {
    const body = req.body as { serial: string; durationSec?: number };
    const duration = Math.max(2, Math.min(20, Math.round(body.durationSec ?? 5)));
    const adbBin = await resolveAdbBin();
    const remoteFile = `/sdcard/Download/taki-rec-${Date.now()}.mp4`;
    const localFile = path.join(os.tmpdir(), `taki-rec-${Date.now()}.mp4`);
    try {
      await execSafe(
        adbBin,
        ["-s", body.serial, "shell", "screenrecord", "--time-limit", String(duration), "--bit-rate", "2000000", remoteFile],
        (duration + 12) * 1000,
      );
      await execSafe(adbBin, ["-s", body.serial, "pull", remoteFile, localFile], 20000);
      const mp4 = fs.readFileSync(localFile);
      return reply
        .header("Content-Type", "video/mp4")
        .header("Cache-Control", "no-store")
        .send(mp4);
    } finally {
      fs.rmSync(localFile, { force: true });
      await execSafe(adbBin, ["-s", body.serial, "shell", "rm", "-f", remoteFile], 4000).catch(() => {});
    }
  });

  // --- ĐẨY ẢNH / VIDEO VÀO THƯ VIỆN GALLERY ANDROID + MEDIA SCANNER ---
  app.post("/internal/media/push", async (req) => {
    const body = req.body as { serial: string; fileName: string; dataBase64: string };
    if (!body.serial || !body.dataBase64) {
      throw new TakiError("VALIDATION_ERROR", "Thiếu serial hoặc dữ liệu ảnh/video.");
    }
    const safeName = (body.fileName || "media.png").replace(/[^a-zA-Z0-9._-]/g, "_");
    const tmpPath = path.join(os.tmpdir(), `taki-media-${Date.now()}-${safeName}`);
    const remoteDir = "/sdcard/Pictures/TAKI";
    const remotePath = `${remoteDir}/${safeName}`;
    const buf = Buffer.from(body.dataBase64, "base64");
    if (buf.length > 100 * 1024 * 1024) {
      throw new TakiError("VALIDATION_ERROR", "Tệp ảnh/video vượt quá giới hạn 100 MB.");
    }
    fs.writeFileSync(tmpPath, buf);
    try {
      const adbBin = await resolveAdbBin();
      await execSafe(adbBin, ["-s", body.serial, "shell", "mkdir", "-p", remoteDir], 5000);
      await execSafe(adbBin, ["-s", body.serial, "push", tmpPath, remotePath], 45000);
      // Kích hoạt MediaScanner để ảnh/video hiện ngay trong Thư viện Ảnh (Gallery / Photos)
      await execSafe(
        adbBin,
        [
          "-s",
          body.serial,
          "shell",
          "am",
          "broadcast",
          "-a",
          "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
          "-d",
          `file://${remotePath}`,
        ],
        5000,
      );
      return { ok: true, remotePath, bytes: buf.length };
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  });

  // --- TỐI ƯU NÓNG KHÔNG CẦN KHỞI ĐỘNG LẠI (ANIMATION 0.5x, DPI/SIZE, WI-FI SELF-HEAL) ---
  app.post("/internal/device/optimize", async (req) => {
    const body = req.body as {
      serial: string;
      animationScale?: number;
      width?: number;
      height?: number;
      dpi?: number;
      healWifi?: boolean;
    };
    const adbBin = await resolveAdbBin();
    const applied: string[] = [];

    if (typeof body.animationScale === "number") {
      const val = String(Math.max(0, Math.min(2, body.animationScale)));
      await execSafe(adbBin, ["-s", body.serial, "shell", "settings", "put", "global", "window_animation_scale", val], 4000);
      await execSafe(adbBin, ["-s", body.serial, "shell", "settings", "put", "global", "transition_animation_scale", val], 4000);
      await execSafe(adbBin, ["-s", body.serial, "shell", "settings", "put", "global", "animator_duration_scale", val], 4000);
      applied.push(`animation(${val}x)`);
    }
    if (body.width && body.height) {
      await execSafe(adbBin, ["-s", body.serial, "shell", "wm", "size", `${body.width}x${body.height}`], 4000);
      applied.push(`size(${body.width}x${body.height})`);
    }
    if (body.dpi) {
      await execSafe(adbBin, ["-s", body.serial, "shell", "wm", "density", String(body.dpi)], 4000);
      applied.push(`dpi(${body.dpi})`);
    }
    if (body.healWifi !== false) {
      await execSafe(adbBin, ["-s", body.serial, "shell", "svc", "wifi", "enable"], 4000).catch(() => {});
      applied.push("wifi(enabled)");
    }
    frameCache.delete(body.serial);
    return { ok: true, applied };
  });

  // --- XEM LOGCAT TRỰC TIẾP CÓ BỘ LỌC ---
  app.get("/internal/device/logcat", async (req) => {
    const q = req.query as { serial?: string; lines?: string; filter?: string };
    if (!q.serial) throw new TakiError("VALIDATION_ERROR", "Thiếu tham số serial.");
    const lines = Math.max(10, Math.min(500, Number(q.lines || 120)));
    const adbBin = await resolveAdbBin();
    const { stdout } = await execSafe(adbBin, ["-s", q.serial, "logcat", "-d", "-t", String(lines)], 8000);
    let rows = stdout.split("\n").filter(Boolean);
    if (q.filter && q.filter.trim()) {
      const kw = q.filter.trim().toLowerCase();
      rows = rows.filter((line) => line.toLowerCase().includes(kw));
    }
    return { serial: q.serial, count: rows.length, lines: rows };
  });

  // --- DỌN APP RÁC CÀI SẴN (GIỮ NGUYÊN PLAY STORE, GMS, CHROME, GBOARD) ---
  app.post("/internal/device/trim-bloat", async (req) => {
    const body = req.body as { serial: string };
    const adbBin = await resolveAdbBin();
    const safeToDisable = [
      "com.google.android.apps.youtube.music",
      "com.google.android.videos",
      "com.google.android.apps.tachyon",
      "com.google.android.apps.docs",
      "com.google.android.apps.maps",
      "com.google.android.keep",
      "com.google.android.calendar",
    ];
    const disabled: string[] = [];
    for (const pkg of safeToDisable) {
      try {
        const { stdout } = await execSafe(adbBin, ["-s", body.serial, "shell", "pm", "disable-user", "--user", "0", pkg], 4000);
        if (/disabled/i.test(stdout)) disabled.push(pkg);
      } catch {
        // Gói không có trên ảnh hiện tại -> bỏ qua
      }
    }
    return { ok: true, disabledCount: disabled.length, disabled };
  });

  // --- ĐIỀU KHIỂN HỆ THỐNG CHUYÊN SÂU (ALLOWLIST AN TOÀN, KHÔNG CHẠY SHELL TÙY Ý) ---
  app.post("/internal/device/command", async (req) => {
    const body = req.body as {
      serial: string;
      command:
        | "open_url"
        | "open_app"
        | "force_stop"
        | "clear_app"
        | "wake_unlock"
        | "notify_open"
        | "notify_close"
        | "open_settings"
        | "stay_awake_on"
        | "stay_awake_off"
        | "airplane_on"
        | "airplane_off";
      arg?: string;
    };
    const adbBin = await resolveAdbBin();
    const s = body.serial;

    switch (body.command) {
      case "open_url": {
        if (!body.arg || !/^https?:\/\/|^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(body.arg)) {
          throw new TakiError("VALIDATION_ERROR", "URL hoặc deep-link không hợp lệ.");
        }
        await execSafe(adbBin, ["-s", s, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", body.arg], 8000);
        return { ok: true, detail: `Đã mở ${body.arg}` };
      }
      case "open_app": {
        if (!body.arg) throw new TakiError("VALIDATION_ERROR", "Thiếu tên gói ứng dụng.");
        await execSafe(adbBin, ["-s", s, "shell", "monkey", "-p", body.arg, "-c", "android.intent.category.LAUNCHER", "1"], 8000);
        return { ok: true, detail: `Đã mở ${body.arg}` };
      }
      case "force_stop": {
        if (!body.arg) throw new TakiError("VALIDATION_ERROR", "Thiếu tên gói ứng dụng.");
        await execSafe(adbBin, ["-s", s, "shell", "am", "force-stop", body.arg], 6000);
        return { ok: true, detail: `Đã buộc dừng ${body.arg}` };
      }
      case "clear_app": {
        if (!body.arg) throw new TakiError("VALIDATION_ERROR", "Thiếu tên gói ứng dụng.");
        await execSafe(adbBin, ["-s", s, "shell", "pm", "clear", body.arg], 8000);
        return { ok: true, detail: `Đã xóa dữ liệu ${body.arg}` };
      }
      case "wake_unlock": {
        await execSafe(adbBin, ["-s", s, "shell", "input", "keyevent", "KEYCODE_WAKEUP"], 4000);
        await execSafe(adbBin, ["-s", s, "shell", "wm", "dismiss-keyguard"], 4000).catch(() => {});
        return { ok: true, detail: "Đã đánh thức & mở khóa màn hình" };
      }
      case "notify_open": {
        await execSafe(adbBin, ["-s", s, "shell", "cmd", "statusbar", "expand-notifications"], 4000);
        return { ok: true, detail: "Đã kéo thanh thông báo" };
      }
      case "notify_close": {
        await execSafe(adbBin, ["-s", s, "shell", "cmd", "statusbar", "collapse"], 4000);
        return { ok: true, detail: "Đã đóng thanh thông báo" };
      }
      case "open_settings": {
        await execSafe(adbBin, ["-s", s, "shell", "am", "start", "-a", "android.settings.SETTINGS"], 5000);
        return { ok: true, detail: "Đã mở Cài đặt Android" };
      }
      case "stay_awake_on": {
        await execSafe(adbBin, ["-s", s, "shell", "svc", "power", "stayon", "true"], 4000);
        return { ok: true, detail: "Đã bật giữ màn hình luôn sáng" };
      }
      case "stay_awake_off": {
        await execSafe(adbBin, ["-s", s, "shell", "svc", "power", "stayon", "false"], 4000);
        return { ok: true, detail: "Đã tắt giữ màn hình luôn sáng" };
      }
      case "airplane_on": {
        await execSafe(adbBin, ["-s", s, "shell", "cmd", "connectivity", "airplane-mode", "enable"], 5000);
        return { ok: true, detail: "Đã bật chế độ Máy bay" };
      }
      case "airplane_off": {
        await execSafe(adbBin, ["-s", s, "shell", "cmd", "connectivity", "airplane-mode", "disable"], 5000);
        return { ok: true, detail: "Đã tắt chế độ Máy bay" };
      }
      default:
        throw new TakiError("VALIDATION_ERROR", "Lệnh điều khiển không nằm trong danh sách cho phép.");
    }
  });

  // --- LIỆT KÊ ỨNG DỤNG BÊN THỨ 3 ĐÃ CÀI (LIVE APP MANAGER) ---
  app.get("/internal/apps/list", async (req) => {
    const q = req.query as { serial?: string };
    if (!q.serial) throw new TakiError("VALIDATION_ERROR", "Thiếu serial.");
    const adbBin = await resolveAdbBin();
    const { stdout } = await execSafe(adbBin, ["-s", q.serial, "shell", "pm", "list", "packages", "-3"], 8000);
    const packages = stdout
      .split("\n")
      .map((l) => l.trim().replace(/^package:/, ""))
      .filter(Boolean)
      .sort();
    return { serial: q.serial, count: packages.length, packages };
  });

  // --- TRÌNH DUYỆT TỆP TRÊN ANDROID (GIỚI HẠN THƯ MỤC AN TOÀN) ---
  app.get("/internal/files/list", async (req) => {
    const q = req.query as { serial?: string; dir?: string };
    if (!q.serial) throw new TakiError("VALIDATION_ERROR", "Thiếu serial.");
    const dir = q.dir || "/sdcard/Download";
    const allowedDirs = ["/sdcard/Download", "/sdcard/Pictures/TAKI", "/data/local/tmp/taki"];
    if (!allowedDirs.some((a) => dir === a || dir.startsWith(`${a}/`))) {
      throw new TakiError("VALIDATION_ERROR", `Chỉ cho phép duyệt các thư mục: ${allowedDirs.join(", ")}`);
    }
    const adbBin = await resolveAdbBin();
    const { stdout } = await execSafe(adbBin, ["-s", q.serial, "shell", "ls", "-la", dir], 6000).catch(() => ({
      stdout: "",
      stderr: "",
    }));
    const entries = stdout
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("total "))
      .map((line) => {
        const parts = line.split(/\s+/);
        const name = parts.slice(7).join(" ");
        return {
          name,
          size: parts[4] || "0",
          isDir: line.startsWith("d"),
          fullPath: `${dir.replace(/\/$/, "")}/${name}`,
        };
      })
      .filter((e) => e.name && e.name !== "." && e.name !== "..");
    return { serial: q.serial, dir, entries };
  });

  app.post("/internal/files/delete", async (req) => {
    const body = req.body as { serial: string; remotePath: string };
    const allowedPrefixes = ["/sdcard/Download/", "/sdcard/Pictures/TAKI/", "/data/local/tmp/taki/"];
    if (!body.remotePath || !allowedPrefixes.some((p) => body.remotePath.startsWith(p))) {
      throw new TakiError("VALIDATION_ERROR", "Chỉ được phép xóa tệp trong thư mục cho phép.");
    }
    const adbBin = await resolveAdbBin();
    await execSafe(adbBin, ["-s", body.serial, "shell", "rm", "-f", body.remotePath], 5000);
    return { ok: true, deleted: body.remotePath };
  });

  // --- NẠP ẢNH QR / ẢNH MẪU VÀO CAMERA ẢO (VIRTUALSCENE POSTER) ---
  app.post("/internal/camera/poster", async (req) => {
    const body = req.body as { serial: string; fileName: string; dataBase64: string; target?: "wall" | "table" };
    if (!body.serial || !body.dataBase64) {
      throw new TakiError("VALIDATION_ERROR", "Thiếu serial hoặc dữ liệu ảnh nạp cho camera ảo.");
    }
    const safeName = (body.fileName || "qr-poster.png").replace(/[^a-zA-Z0-9._-]/g, "_");
    const posterDir = path.join(os.tmpdir(), "taki-camera-posters");
    fs.mkdirSync(posterDir, { recursive: true });
    const posterPath = path.join(posterDir, `${body.serial}-${safeName}`);
    fs.writeFileSync(posterPath, Buffer.from(body.dataBase64, "base64"));

    const adbBin = await resolveAdbBin();
    const target = body.target === "table" ? "table" : "wall";
    try {
      await execSafe(adbBin, ["-s", body.serial, "emu", "virtualscene-poster", target, posterPath], 6000);
      return { ok: true, mode: "virtualscene-poster", target, posterPath };
    } catch {
      // Dự phòng cho máy Android thật USB: đẩy vào thư mục ảnh Camera để mở test
      const remotePath = `/sdcard/Pictures/TAKI-Camera/${safeName}`;
      await execSafe(adbBin, ["-s", body.serial, "shell", "mkdir", "-p", "/sdcard/Pictures/TAKI-Camera"], 4000);
      await execSafe(adbBin, ["-s", body.serial, "push", posterPath, remotePath], 15000);
      return { ok: true, mode: "gallery-fallback", remotePath };
    }
  });

  // --- CÀI APK TỪ DỮ LIỆU TẢI LÊN (KÉO-THẢ TỪ TRÌNH DUYỆT) ---
  app.post("/internal/apps/install-buffer", async (req) => {
    const body = req.body as { serial: string; fileName: string; dataBase64: string };
    if (!body.serial || !body.dataBase64) {
      throw new TakiError("VALIDATION_ERROR", "Thiếu serial hoặc nội dung tệp APK.");
    }
    const safeName = (body.fileName || "upload.apk").replace(/[^a-zA-Z0-9._-]/g, "_");
    const tmpPath = path.join(os.tmpdir(), `taki-apk-${Date.now()}-${safeName}`);
    const buf = Buffer.from(body.dataBase64, "base64");
    if (buf.length > 150 * 1024 * 1024) {
      throw new TakiError("VALIDATION_ERROR", "Tệp APK vượt quá giới hạn 150 MB.");
    }
    fs.writeFileSync(tmpPath, buf);
    try {
      const adbBin = await resolveAdbBin();
      const { stdout } = await execSafe(adbBin, ["-s", body.serial, "install", "-r", tmpPath], 90000);
      return { ok: true, bytes: buf.length, output: stdout.trim() };
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  });

  function getDiskAvailableGb(): number {
    try {
      const stat = fs.statfsSync(process.cwd());
      return Number(((stat.bavail * stat.bsize) / 1024 ** 3).toFixed(2));
    } catch {
      return 0;
    }
  }

  async function registerWithControl(): Promise<void> {
    const env = await probeEnvironment();
    await fetch(`${controlUrl}/v1/workers/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: workerId,
        hostname: os.hostname(),
        baseUrl: `http://${host}:${port}`,
        platform: process.platform === "linux" ? "linux-avd" : "mac-avd",
        version: "1.0.0",
        maxDevices: 6,
        cpuCores: os.cpus().length,
        ramTotalMb: Math.round(os.totalmem() / (1024 * 1024)),
        ramAvailableMb: Math.round(os.freemem() / (1024 * 1024)),
        diskAvailableGb: getDiskAvailableGb(),
        capabilities: env.tools.filter((t) => t.found).map((t) => t.name),
      }),
    });
  }

  async function sendHeartbeat(): Promise<void> {
    await fetch(`${controlUrl}/v1/workers/${workerId}/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ramAvailableMb: Math.round(os.freemem() / (1024 * 1024)),
        diskAvailableGb: getDiskAvailableGb(),
      }),
    });
  }

  return { app, workerId, registerWithControl, sendHeartbeat };
}
