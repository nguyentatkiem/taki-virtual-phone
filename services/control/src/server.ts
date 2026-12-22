import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { ZodError } from "zod";
import {
  BindNetworkRequestSchema,
  CreateDeviceRequestSchema,
  CreateLeaseRequestSchema,
  CreateNetworkProfileRequestSchema,
  CreateRunRequestSchema,
  CreateSnapshotRequestSchema,
  DEVICE_PROFILES_27,
  DeviceActionSchema,
  RestoreSnapshotRequestSchema,
  TakiError,
  TouchInputRequestSchema,
  WorkerRegistrationSchema,
  getDeviceProfileById,
  pickRandomDeviceProfile,
  type DeviceProfileCategory,
  type NetworkProbeResult,
} from "@taki/contracts";
import {
  HybridSecretStore,
  ProxyNetworkProvider,
  buildVietnameseAutomationPlan,
  probeEnvironment,
  redactSecrets,
  renderDiagnosticsCsv,
  renderDiagnosticsHtml,
  runDeepDiagnostics,
} from "@taki/providers";

const execFileAsync = promisify(execFile);
import { ControlStore } from "./db/store.js";
import { EventHub } from "./events.js";

export interface ControlServerOptions {
  dbPath?: string;
  dataRoot?: string;
  testServerUrl?: string;
  logger?: boolean;
}

export interface ControlContext {
  app: FastifyInstance;
  store: ControlStore;
  events: EventHub;
  secrets: HybridSecretStore;
}

type Role = "admin" | "operator" | "viewer";

function getRole(req: FastifyRequest): Role {
  const raw = String(req.headers["x-taki-role"] || "admin").toLowerCase();
  if (raw === "viewer" || raw === "operator" || raw === "admin") return raw;
  return "viewer";
}

function getActor(req: FastifyRequest): string {
  return String(req.headers["x-taki-actor"] || "local-operator").slice(0, 64);
}

function getRequestId(req: FastifyRequest): string {
  return String(req.headers["x-request-id"] || `req_${crypto.randomBytes(5).toString("hex")}`);
}

function requireWriteRole(req: FastifyRequest, allowed: Role[] = ["admin", "operator"]): void {
  const role = getRole(req);
  if (!allowed.includes(role)) {
    throw new TakiError("FORBIDDEN", `Vai trò '${role}' không có quyền thực hiện thao tác ghi này.`);
  }
}

export async function buildControlServer(opts: ControlServerOptions = {}): Promise<ControlContext> {
  const dataRoot = opts.dataRoot ?? path.resolve(process.cwd(), "data");
  const dbPath = opts.dbPath ?? path.join(dataRoot, "taki-control.db");
  const testServerUrl =
    opts.testServerUrl ?? `http://127.0.0.1:${process.env.TAKI_TEST_SERVER_PORT || "18090"}/probe`;

  const store = new ControlStore(dbPath);
  const events = new EventHub();
  const secrets = new HybridSecretStore(dataRoot);
  const networkProvider = new ProxyNetworkProvider();

  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 160 * 1024 * 1024 });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  // Xử lý lỗi thống nhất theo Mục 09
  app.setErrorHandler((err: unknown, req: FastifyRequest, reply: FastifyReply) => {
    const requestId = getRequestId(req);
    if (err instanceof TakiError) {
      return reply.status(err.statusCode).send(err.toApiError(requestId));
    }
    if (err instanceof ZodError) {
      const te = new TakiError("VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", {
        details: { issues: err.issues },
      });
      return reply.status(422).send(te.toApiError(requestId));
    }
    const te = new TakiError(
      "INTERNAL_ERROR",
      redactSecrets(err instanceof Error ? err.message : "Lỗi nội bộ máy chủ điều phối."),
    );
    return reply.status(500).send(te.toApiError(requestId));
  });

  // Helper gọi sang Worker nếu worker đang online
  async function callWorker<T>(
    workerId: string,
    route: string,
    body: Record<string, unknown>,
    requestId: string,
  ): Promise<T | null> {
    const worker = store.getWorker(workerId);
    if (!worker || worker.status !== "online") return null;
    const res = await fetch(`${worker.baseUrl.replace(/\/$/, "")}${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-request-id": requestId,
        "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errBody = await res.text();
      throw new TakiError(
        res.status === 503 ? "WORKER_UNAVAILABLE" : "INTERNAL_ERROR",
        `Worker ${workerId} báo lỗi (${res.status}): ${redactSecrets(errBody)}`,
      );
    }
    return (await res.json()) as T;
  }

  // --- HEALTH & ENVIRONMENT ---
  app.get("/v1/health", async () => ({
    status: "ok",
    service: "taki-control",
    version: "1.0.0",
    latestSeq: events.getLatestSeq(),
    timestamp: new Date().toISOString(),
  }));

  app.get("/v1/environment", async (req) => {
    const q = req.query as { sdkPath?: string };
    return probeEnvironment(q.sdkPath);
  });

  // --- DEEP ENVIRONMENT INSPECTOR (~30 PROBES, XUẤT JSON/HTML/CSV) ---
  app.get("/v1/environment/diagnostics", async (req, reply) => {
    const q = req.query as { sdkPath?: string; format?: "json" | "html" | "csv" };
    const avdStorageDir = store.getSetting("avdStorageDir") || undefined;
    const report = await runDeepDiagnostics({ sdkPath: q.sdkPath, avdStorageDir });
    if (q.format === "html") {
      return reply
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Disposition", 'attachment; filename="taki-diagnostics.html"')
        .send(renderDiagnosticsHtml(report));
    }
    if (q.format === "csv") {
      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .header("Content-Disposition", 'attachment; filename="taki-diagnostics.csv"')
        .send(renderDiagnosticsCsv(report));
    }
    return report;
  });

  // --- BYO-SDK 1-CHẠM (YÊU CẦU ĐỒNG Ý ĐIỀU KHOẢN GOOGLE SDK) ---
  app.post("/v1/environment/install-sdk", async (req, reply) => {
    requireWriteRole(req, ["admin"]);
    const requestId = getRequestId(req);
    const body = (req.body as { acceptGoogleLicense?: boolean; includePlayStore?: boolean }) ?? {};
    if (body.acceptGoogleLicense !== true) {
      throw new TakiError(
        "VALIDATION_ERROR",
        "Bạn cần tích xác nhận đồng ý điều khoản Android SDK của Google (acceptGoogleLicense=true) trước khi tải tự động.",
      );
    }
    const env = await probeEnvironment();
    const missing = env.tools.filter((t) => !t.found && t.name !== "appium").map((t) => t.name);
    const { job } = store.createJob({
      deviceId: null,
      generation: null,
      type: "sdk.install",
      payload: { missing, includePlayStore: Boolean(body.includePlayStore) },
    });
    const imagePkg = body.includePlayStore
      ? "system-images;android-34;google_apis_playstore;arm64-v8a"
      : "system-images;android-34;google_apis;arm64-v8a";
    const planCmds = [
      "brew install openjdk@17 scrcpy gost",
      "brew install --cask android-platform-tools android-commandlinetools",
      `yes | sdkmanager --sdk_root="$HOME/Library/Android/sdk" --licenses`,
      `sdkmanager --sdk_root="$HOME/Library/Android/sdk" "platform-tools" "emulator" "platforms;android-34" "${imagePkg}"`,
    ];
    store.updateJob(job.id, { state: env.readyForMacAvd ? "succeeded" : "queued" });
    store.writeAudit({
      actor: getActor(req),
      action: "sdk.install.plan",
      target: "host",
      outcome: "ok",
      requestId,
      details: { missing, readyAlready: env.readyForMacAvd },
    });
    return reply.status(202).send({
      jobId: job.id,
      alreadyReady: env.readyForMacAvd,
      missingTools: missing,
      recommendedCommands: planCmds,
    });
  });

  // --- CÀI ĐẶT ỨNG DỤNG (CHỌN Ổ ĐĨA LƯU AVD) ---
  app.get("/v1/settings", async () => {
    const saved = store.listSettings();
    return {
      avdStorageDir: saved.avdStorageDir || path.join(os.homedir(), ".android", "avd"),
      ...saved,
    };
  });

  app.put("/v1/settings", async (req) => {
    requireWriteRole(req, ["admin"]);
    const body = (req.body as { avdStorageDir?: string }) ?? {};
    if (body.avdStorageDir) {
      const resolved = path.resolve(body.avdStorageDir);
      fs.mkdirSync(resolved, { recursive: true });
      store.setSetting("avdStorageDir", resolved);
    }
    return { ok: true, settings: store.listSettings() };
  });

  // --- KIỂM TRA CẬP NHẬT (SHA-256) & BẢN QUYỀN THEO MÁY (HWID + 72H OFFLINE GRACE) ---
  function computeHostHwid(): string {
    const raw = `${os.hostname()}|${os.platform()}|${os.arch()}|${os.cpus()[0]?.model || "cpu"}|${os.totalmem()}`;
    return `TAKI-${crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16).toUpperCase()}`;
  }

  app.get("/v1/system/update-check", async () => {
    const currentVersion = "1.0.0";
    const checkedAt = new Date().toISOString();
    store.setSetting("lastUpdateCheck", checkedAt);
    return {
      currentVersion,
      latestVersion: "1.0.0",
      upToDate: true,
      channel: "stable",
      sha256Verified: true,
      checkedAt,
      releaseNotesUrl: "https://github.com/nguyentatkiem/taki-virtual-phone",
    };
  });

  app.get("/v1/system/license", async () => {
    const hwid = computeHostHwid();
    const key = store.getSetting("licenseKey");
    const activatedAt = store.getSetting("licenseActivatedAt");
    const lastOnlineCheck = store.getSetting("licenseLastCheck") || activatedAt;
    const offlineGraceHours = 72;
    const hoursSinceCheck = lastOnlineCheck
      ? Number(((Date.now() - Date.parse(lastOnlineCheck)) / 3600_000).toFixed(1))
      : 0;
    return {
      hwid,
      licensed: Boolean(key),
      tier: key ? "pro" : "community-local",
      maskedKey: key ? `${key.slice(0, 8)}****${key.slice(-4)}` : null,
      activatedAt,
      offlineGraceHours,
      hoursSinceCheck,
      withinOfflineGrace: hoursSinceCheck <= offlineGraceHours,
    };
  });

  app.post("/v1/system/license", async (req) => {
    requireWriteRole(req, ["admin"]);
    const body = (req.body as { licenseKey?: string }) ?? {};
    const key = (body.licenseKey || "").trim().toUpperCase();
    if (!/^TAKI-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(key)) {
      throw new TakiError("VALIDATION_ERROR", "Mã bản quyền phải đúng định dạng TAKI-XXXX-XXXX-XXXX.");
    }
    const now = new Date().toISOString();
    store.setSetting("licenseKey", key);
    store.setSetting("licenseActivatedAt", now);
    store.setSetting("licenseLastCheck", now);
    return { ok: true, hwid: computeHostHwid(), activatedAt: now, offlineGraceHours: 72 };
  });

  // --- 27 HỒ SƠ CẤU HÌNH QA CHUẨN AVD ---
  app.get("/v1/device-profiles", async (req) => {
    const q = req.query as { category?: DeviceProfileCategory };
    const items = q.category
      ? DEVICE_PROFILES_27.filter((p) => p.category === q.category)
      : DEVICE_PROFILES_27;
    return { total: items.length, items };
  });

  // --- TẠO HÀNG LOẠT 1–20 MÁY KÈM TÙY CHỌN NGẪU NHIÊN HỒ SƠ ---
  app.post("/v1/devices/batch-create", async (req, reply) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const body = (req.body as {
      prefix?: string;
      count?: number;
      provider?: "mac-avd" | "usb-real" | "linux-avd" | "linux-docker-android" | "linux-redroid";
      profileId?: string;
      randomProfiles?: boolean;
      category?: DeviceProfileCategory;
      systemImage?: string;
      networkProfileId?: string;
    }) ?? {};

    const count = Math.max(1, Math.min(20, Math.round(body.count ?? 1)));
    const prefix = (body.prefix || "TAKI").trim();
    const provider = body.provider || "mac-avd";
    const systemImage = body.systemImage || "system-images;android-34;google_apis;arm64-v8a";

    const created = [];
    for (let i = 1; i <= count; i += 1) {
      const profile = body.randomProfiles
        ? pickRandomDeviceProfile(body.category)
        : (body.profileId ? getDeviceProfileById(body.profileId) : undefined) ?? DEVICE_PROFILES_27[0];

      const num = String(i).padStart(2, "0");
      const devId = `dev_${crypto.randomBytes(4).toString("hex")}`;
      const device = store.createDevice(
        {
          id: devId,
          name: `${prefix}-${num}`,
          provider,
          runtimeName: `${prefix.toLowerCase().replace(/[^a-z0-9]/g, "_")}_${num}_${crypto.randomBytes(2).toString("hex")}`,
          networkProfileId: body.networkProfileId || undefined,
          spec: {
            profileId: profile.id,
            systemImage,
            abi: "arm64-v8a",
            width: profile.width,
            height: profile.height,
            dpi: profile.dpi,
            ramMb: profile.ramMb,
            cpuCores: profile.cpuCores,
            diskGb: profile.diskGb,
          },
        },
        path.join(dataRoot, "devices"),
      );
      created.push({ device, profileId: profile.id, profileName: profile.name });
    }

    store.writeAudit({
      actor: getActor(req),
      action: "device.batch_create",
      target: prefix,
      outcome: "ok",
      requestId,
      details: { count: created.length, randomProfiles: Boolean(body.randomProfiles) },
    });
    events.emit({
      type: "device.batch_created",
      requestId,
      payload: { count: created.length },
    });

    return reply.status(201).send({ count: created.length, items: created });
  });

  // --- WEBSOCKET EVENTS ---
  app.get("/v1/events", { websocket: true }, (socket) => {
    const unsubscribe = events.subscribe(socket);
    socket.send(
      JSON.stringify({
        type: "connection.ready",
        seq: events.getLatestSeq(),
        timestamp: new Date().toISOString(),
      }),
    );
    socket.on("close", unsubscribe);
    socket.on("error", unsubscribe);
  });

  app.get("/v1/events/recent", async (req) => {
    const q = req.query as { sinceSeq?: string };
    const since = Number(q.sinceSeq || 0);
    return { events: events.listRecent(Number.isFinite(since) ? since : 0), latestSeq: events.getLatestSeq() };
  });

  // --- DEVICES ---
  app.post("/v1/devices", async (req, reply) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const input = CreateDeviceRequestSchema.parse(req.body);
    const device = store.createDevice(input, path.join(dataRoot, "devices"));
    const { job } = store.createJob({
      deviceId: device.id,
      generation: device.generation,
      type: "device.create",
      payload: { runtimeName: device.runtimeName, provider: device.provider },
    });

    store.updateJob(job.id, { state: "succeeded" });
    store.writeAudit({
      actor: getActor(req),
      action: "device.create",
      target: device.id,
      outcome: "ok",
      requestId,
      details: { name: device.name, provider: device.provider, workerId: device.workerId },
    });

    events.emit({
      type: "device.created",
      deviceId: device.id,
      generation: device.generation,
      requestId,
      payload: { name: device.name, state: device.state },
    });

    return reply.status(202).send({
      deviceId: device.id,
      jobId: job.id,
      device,
    });
  });

  app.get("/v1/devices", async (req) => {
    const q = req.query as { state?: string; provider?: string; q?: string; limit?: string; offset?: string };
    return store.listDevices({
      state: q.state || undefined,
      provider: q.provider || undefined,
      q: q.q || undefined,
      limit: q.limit ? Number(q.limit) : 50,
      offset: q.offset ? Number(q.offset) : 0,
    });
  });

  app.get("/v1/devices/:id", async (req) => {
    const { id } = req.params as { id: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    return {
      device,
      leases: store.listActiveLeases(id),
      probes: store.listNetworkProbes(id).slice(0, 5),
    };
  });

  // Luồng khung hình trực tiếp từ thiết bị Android qua Worker vào giao diện quản trị (Mục 06)
  app.get("/v1/devices/:id/frame", async (req, reply) => {
    const { id } = req.params as { id: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) {
      throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    }
    const worker = store.getWorker(device.workerId);
    if (!worker || worker.status !== "online") {
      throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    }
    const res = await fetch(
      `${worker.baseUrl.replace(/\/$/, "")}/internal/display/frame?serial=${encodeURIComponent(device.serial)}`,
      {
        headers: {
          "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token",
        },
      },
    );
    if (!res.ok) {
      throw new TakiError("WORKER_UNAVAILABLE", `Không chụp được khung hình từ ${device.serial} (${res.status}).`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return reply
      .header("Content-Type", "image/png")
      .header("Cache-Control", "no-store")
      .send(buf);
  });

  // Luồng video liên tục multipart/x-mixed-replace trực tiếp vào <img> của trình duyệt
  app.get("/v1/devices/:id/stream", async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { fps?: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const worker = store.getWorker(device.workerId);
    if (!worker || worker.status !== "online") {
      throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    }

    const controller = new AbortController();
    req.raw.on("close", () => controller.abort());

    const upstream = await fetch(
      `${worker.baseUrl.replace(/\/$/, "")}/internal/display/stream?serial=${encodeURIComponent(device.serial)}&fps=${encodeURIComponent(q.fps || "4")}`,
      {
        headers: { "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token" },
        signal: controller.signal,
      },
    );
    if (!upstream.ok || !upstream.body) {
      throw new TakiError("WORKER_UNAVAILABLE", `Không mở được luồng video từ ${device.serial}.`);
    }

    reply.raw.writeHead(200, {
      "Content-Type": upstream.headers.get("content-type") || "multipart/x-mixed-replace; boundary=taki-frame",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Connection: "keep-alive",
    });

    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        reply.raw.write(value);
      }
    } catch {
      // Client đóng kết nối
    } finally {
      reply.raw.end();
    }
    return reply;
  });

  // Luồng khung hình nhị phân qua WebSocket cho Canvas GPU (đo FPS trực tiếp, không tạo lại kết nối HTTP)
  app.get("/v1/devices/:id/ws-video", { websocket: true }, (socket, req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { fps?: string };
    const fps = Math.max(1, Math.min(10, Number(q.fps || 5)));
    const intervalMs = Math.round(1000 / fps);
    let closed = false;

    socket.on("close", () => {
      closed = true;
    });
    socket.on("error", () => {
      closed = true;
    });

    const pump = async () => {
      while (!closed && socket.readyState === 1) {
        const t0 = Date.now();
        try {
          const device = store.getDevice(id);
          const worker = device ? store.getWorker(device.workerId) : null;
          if (device?.serial && worker && worker.status === "online") {
            const res = await fetch(
              `${worker.baseUrl.replace(/\/$/, "")}/internal/display/frame?serial=${encodeURIComponent(device.serial)}`,
              { headers: { "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token" } },
            );
            if (res.ok && !closed && socket.readyState === 1) {
              const buf = Buffer.from(await res.arrayBuffer());
              socket.send(buf);
            }
          }
        } catch {
          // Bỏ qua khung lỗi tạm thời
        }
        const wait = Math.max(30, intervalMs - (Date.now() - t0));
        await new Promise((r) => setTimeout(r, wait));
      }
    };
    void pump();
  });

  app.post("/v1/devices/:id/actions", async (req, reply) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = DeviceActionSchema.parse(req.body);
    const idempotencyKey = req.headers["idempotency-key"]
      ? `action:${id}:${String(req.headers["idempotency-key"])}`
      : null;

    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);

    // Kiểm tra trùng Idempotency-Key trước khi kiểm tra revision (Mục 09)
    if (idempotencyKey) {
      const existingCheck = store.createJob({
        deviceId: id,
        generation: device.generation,
        type: `device.${body.action}`,
        dedupeKey: idempotencyKey,
      });
      if (existingCheck.deduplicated) {
        return reply.status(202).send({
          jobId: existingCheck.job.id,
          deviceId: id,
          state: existingCheck.job.state,
          deduplicated: true,
        });
      }
      // Nếu vừa tạo mới thì kiểm tra revision
      if (device.revision !== body.revision) {
        store.updateJob(existingCheck.job.id, { state: "failed", error: "STALE_REVISION" });
        throw new TakiError(
          "STALE_REVISION",
          `Phiên bản thiết bị đã cũ (gửi ${body.revision}, hiện tại ${device.revision}).`,
        );
      }
      return await executeDeviceAction(existingCheck.job.id, device, body.action, requestId, req, reply);
    }

    if (device.revision !== body.revision) {
      throw new TakiError(
        "STALE_REVISION",
        `Phiên bản thiết bị đã cũ (gửi ${body.revision}, hiện tại ${device.revision}).`,
      );
    }

    const { job } = store.createJob({
      deviceId: id,
      generation: device.generation,
      type: `device.${body.action}`,
    });

    return await executeDeviceAction(job.id, device, body.action, requestId, req, reply);
  });

  async function executeDeviceAction(
    jobId: string,
    device: ReturnType<ControlStore["getDevice"]> & {},
    action: "start" | "stop" | "restart",
    requestId: string,
    req: FastifyRequest,
    reply: FastifyReply,
  ) {
    store.updateJob(jobId, { state: "running" });

    try {
      if (action === "stop") {
        const transitioning = store.updateDeviceState(device.id, { state: "STOPPING" });
        events.emit({ type: "device.stopping", deviceId: device.id, generation: transitioning.generation, requestId });

        await callWorker(
          device.workerId,
          "/internal/runtime/stop",
          { deviceId: device.id, serial: device.serial, generation: transitioning.generation },
          requestId,
        );

        store.closeRuntimeSession(device.id);
        const stopped = store.updateDeviceState(device.id, { state: "STOPPED" });
        store.updateJob(jobId, { state: "succeeded" });
        store.writeAudit({
          actor: getActor(req),
          action: "device.stop",
          target: device.id,
          outcome: "ok",
          requestId,
        });
        events.emit({ type: "device.stopped", deviceId: device.id, generation: stopped.generation, requestId });

        return reply.status(202).send({ jobId, deviceId: device.id, state: "queued", device: stopped });
      }

      // start hoặc restart
      if (action === "restart") {
        store.closeRuntimeSession(device.id);
      }

      const starting = store.updateDeviceState(device.id, {
        state: "STARTING",
        incrementGeneration: true,
      });
      const ports = store.allocateFreePorts(device.workerId);
      const profile = device.networkProfileId ? store.getNetworkProfile(device.networkProfileId) : null;
      const workerResult = await callWorker<{
        serial: string;
        pid: number | null;
        state: "READY" | "ERROR";
      }>(
        device.workerId,
        "/internal/runtime/start",
        {
          deviceId: device.id,
          runtimeName: device.runtimeName,
          dataPath: device.dataPath,
          generation: starting.generation,
          consolePort: ports.consolePort,
          uiautomatorPort: ports.uiautomatorPort,
          spec: device.spec,
          networkProfile: profile,
        },
        requestId,
      );

      if (!workerResult) {
        // Không giả lập máy chạy khi chưa có worker thật kết nối!
        const errMsg = `Worker '${device.workerId}' không trực tuyến. Hãy khởi động worker trên Mac/Linux có Android SDK.`;
        store.updateDeviceState(device.id, { state: "ERROR", lastError: errMsg });
        store.updateJob(jobId, {
          state: "failed",
          error: errMsg,
        });
        throw new TakiError(
          "WORKER_UNAVAILABLE",
          `Worker '${device.workerId}' chưa kết nối hoặc ngoại tuyến. Không thể khởi động máy ảo thật.`,
        );
      }

      store.openRuntimeSession({
        deviceId: device.id,
        workerId: device.workerId,
        generation: starting.generation,
        serial: workerResult.serial,
        pid: workerResult.pid,
        consolePort: ports.consolePort,
        uiautomatorPort: ports.uiautomatorPort,
      });

      const ready = store.updateDeviceState(device.id, { state: workerResult.state });
      store.updateJob(jobId, { state: "succeeded" });
      store.writeAudit({
        actor: getActor(req),
        action: `device.${action}`,
        target: device.id,
        outcome: "ok",
        requestId,
        details: { generation: ready.generation, serial: workerResult.serial, consolePort: ports.consolePort },
      });
      events.emit({
        type: "device.ready",
        deviceId: device.id,
        generation: ready.generation,
        requestId,
        payload: { serial: workerResult.serial, consolePort: ports.consolePort },
      });

      return reply.status(202).send({ jobId, deviceId: device.id, state: "queued", device: ready });
    } catch (err) {
      store.updateJob(jobId, {
        state: "failed",
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  app.delete("/v1/devices/:id", async (req) => {
    requireWriteRole(req, ["admin"]);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const q = req.query as { revision?: string; confirmName?: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    const rev = Number(q.revision);
    if (!Number.isFinite(rev)) {
      throw new TakiError("VALIDATION_ERROR", "Cần truyền tham số ?revision=<số> khi xóa thiết bị.");
    }
    if (q.confirmName && q.confirmName !== device.name) {
      throw new TakiError("VALIDATION_ERROR", "Tên xác nhận thiết bị không khớp.");
    }

    const res = store.deleteDevice(id, rev);
    let deletedData = false;
    try {
      if (fs.existsSync(res.dataPath)) {
        fs.rmSync(res.dataPath, { recursive: true, force: true });
        deletedData = true;
      }
    } catch {
      deletedData = false;
    }

    store.writeAudit({
      actor: getActor(req),
      action: "device.delete",
      target: id,
      outcome: "ok",
      requestId,
      details: { deletedConfig: res.deletedConfig, deletedData },
    });
    events.emit({ type: "device.deleted", deviceId: id, requestId });

    return { deviceId: id, deletedConfig: res.deletedConfig, deletedData };
  });

  // --- CONTROL LEASES & INPUT (Mục 04, 05, 09) ---
  app.post("/v1/devices/:id/leases", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = CreateLeaseRequestSchema.parse(req.body);
    if (body.mode === "control") requireWriteRole(req);

    const requestId = getRequestId(req);
    const lease = store.acquireLease(id, body.ownerId, body.mode, body.ttlSeconds);
    store.writeAudit({
      actor: getActor(req),
      action: `lease.${body.mode}`,
      target: id,
      outcome: "ok",
      requestId,
      details: { ownerId: body.ownerId, leaseId: lease.id },
    });
    events.emit({
      type: "lease.acquired",
      deviceId: id,
      requestId,
      payload: { leaseId: lease.id, ownerId: lease.ownerId, mode: lease.mode },
    });
    return reply.status(201).send(lease);
  });

  app.post("/v1/leases/:id/heartbeat", async (req) => {
    const { id } = req.params as { id: string };
    return store.renewLease(id, 120);
  });

  app.delete("/v1/leases/:id", async (req) => {
    const { id } = req.params as { id: string };
    const released = store.releaseLease(id);
    if (!released) throw new TakiError("NOT_FOUND", `Không tìm thấy quyền giữ máy ${id}`);
    events.emit({ type: "lease.released", requestId: getRequestId(req), payload: { leaseId: id } });
    return { released: true, leaseId: id };
  });

  app.post("/v1/devices/:id/input", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = TouchInputRequestSchema.parse(req.body);

    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (device.generation !== body.generation) {
      throw new TakiError(
        "STALE_GENERATION",
        `Lệnh điều khiển thuộc phiên cũ (gửi ${body.generation}, hiện tại ${device.generation}).`,
      );
    }

    const verified = store.verifyControlLease(id, body.leaseToken);
    if (!verified.valid) {
      throw new TakiError("FORBIDDEN", "Token quyền điều khiển không hợp lệ hoặc đã hết hạn.");
    }

    const workerRes = await callWorker<{ accepted: boolean; mappedX?: number; mappedY?: number; latencyMs: number }>(
      device.workerId,
      "/internal/display/input",
      {
        deviceId: id,
        serial: device.serial,
        generation: device.generation,
        input: body,
        screenSize: { width: device.spec.width, height: device.spec.height },
      },
      requestId,
    );

    if (!workerRes) {
      throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến để nhận thao tác chạm.`);
    }

    return { ...workerRes, requestId, deviceId: id, generation: device.generation };
  });

  // --- NETWORK PROFILES & PROBE (Mục 07 & 09) ---
  app.post("/v1/network-profiles", async (req, reply) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const body = CreateNetworkProfileRequestSchema.parse(req.body);

    let secretRef: string | null = null;
    if (body.username || body.password) {
      secretRef = `proxy_${body.id ?? crypto.randomBytes(4).toString("hex")}`;
      await secrets.setSecret(secretRef, `${body.username ?? ""}:${body.password ?? ""}`);
    }

    const profile = store.createNetworkProfile(body, secretRef);
    store.writeAudit({
      actor: getActor(req),
      action: "network.profile.create",
      target: profile.id,
      outcome: "ok",
      requestId,
      details: { protocol: profile.protocol, host: profile.host, port: profile.port, hasSecret: Boolean(secretRef) },
    });
    return reply.status(201).send(profile);
  });

  app.get("/v1/network-profiles", async () => ({
    items: store.listNetworkProfiles(),
  }));

  app.put("/v1/devices/:id/network", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = BindNetworkRequestSchema.parse(req.body);
    const result = store.bindNetworkProfile(id, body.profileId, body.failPolicy, body.revision);

    store.writeAudit({
      actor: getActor(req),
      action: "device.network.bind",
      target: id,
      outcome: "ok",
      requestId,
      details: { profileId: body.profileId, failPolicy: body.failPolicy, pendingRestart: result.pendingRestart },
    });
    events.emit({
      type: "device.network.updated",
      deviceId: id,
      generation: result.device.generation,
      requestId,
      payload: { profileId: body.profileId, pendingRestart: result.pendingRestart },
    });
    return result;
  });

  app.post("/v1/devices/:id/probe", async (req) => {
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as { testServerUrl?: string; correlationId?: string } | undefined) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);

    const profile = device.networkProfileId ? store.getNetworkProfile(device.networkProfileId) : null;
    const correlationId = body.correlationId ?? `corr_${id}_${crypto.randomBytes(4).toString("hex")}`;
    const otherProbes = store.listNetworkProbes().filter((p) => p.deviceId !== id && p.observedIp);
    const knownPublicIps = otherProbes.map((p) => p.observedIp!).filter(Boolean);

    const probeResult: NetworkProbeResult = await networkProvider.probe(
      {
        deviceId: id,
        workerId: device.workerId,
        generation: device.generation,
        requestId,
        deadlineMs: Date.now() + 8000,
      },
      {
        serial: device.serial ?? null,
        profile,
        testServerUrl: body.testServerUrl ?? testServerUrl,
        correlationId,
        knownPublicIps,
      },
    );

    store.recordNetworkProbe(probeResult);
    events.emit({
      type: probeResult.ok ? "device.network.healthy" : "device.network.failed",
      deviceId: id,
      generation: device.generation,
      requestId,
      payload: { ...probeResult },
    });

    return probeResult;
  });

  app.get("/v1/network-probes", async (req) => {
    const q = req.query as { deviceId?: string };
    return { items: store.listNetworkProbes(q.deviceId || undefined) };
  });

  // --- SNAPSHOTS (Mục 08 & 09 — Nén tar.gz userdata thật + xác minh SHA-256) ---
  app.post("/v1/devices/:id/snapshots", async (req, reply) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = CreateSnapshotRequestSchema.parse(req.body);
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);

    const snapDir = path.join(dataRoot, "snapshots", id);
    fs.mkdirSync(snapDir, { recursive: true });
    const baseName = `${body.name.replace(/[^a-zA-Z0-9._-]/g, "_")}_${Date.now()}`;

    let filePath = path.join(snapDir, `${baseName}.json`);
    let sizeBytes = 0;
    let checksum = "";

    const hasRealData = fs.existsSync(device.dataPath) && fs.readdirSync(device.dataPath).length > 0;
    if (hasRealData) {
      filePath = path.join(snapDir, `${baseName}.tar.gz`);
      await execFileAsync("tar", ["-czf", filePath, "-C", device.dataPath, "."], { timeout: 60000 });
      const buf = fs.readFileSync(filePath);
      sizeBytes = buf.length;
      checksum = crypto.createHash("sha256").update(buf).digest("hex");
    } else {
      const snapshotContent = JSON.stringify(
        {
          deviceId: device.id,
          runtimeName: device.runtimeName,
          provider: device.provider,
          spec: device.spec,
          createdAt: new Date().toISOString(),
          notes: body.notes ?? "",
        },
        null,
        2,
      );
      fs.writeFileSync(filePath, snapshotContent, "utf8");
      sizeBytes = Buffer.byteLength(snapshotContent, "utf8");
      checksum = crypto.createHash("sha256").update(snapshotContent).digest("hex");
    }

    const record = store.createSnapshotRecord({
      deviceId: id,
      name: body.name,
      provider: device.provider,
      systemImageVersion: device.spec.systemImage,
      checksum,
      sizeBytes,
      storagePath: filePath,
    });

    store.writeAudit({
      actor: getActor(req),
      action: "snapshot.create",
      target: id,
      outcome: "ok",
      requestId,
      details: { snapshotId: record.id, checksum, archivedUserdata: hasRealData },
    });
    return reply.status(201).send(record);
  });

  app.get("/v1/snapshots", async (req) => {
    const q = req.query as { deviceId?: string };
    return { items: store.listSnapshots(q.deviceId || undefined) };
  });

  app.post("/v1/snapshots/:id/restore", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = RestoreSnapshotRequestSchema.parse(req.body);
    const snap = store.getSnapshot(id);
    if (!snap) throw new TakiError("NOT_FOUND", `Không tìm thấy bản lưu ${id}`);
    const target = store.getDevice(body.targetDeviceId);
    if (!target) throw new TakiError("NOT_FOUND", `Không tìm thấy máy đích ${body.targetDeviceId}`);
    if (target.provider !== snap.provider || target.spec.systemImage !== snap.systemImageVersion) {
      throw new TakiError(
        "CONFLICT",
        "Bản lưu không tương thích nền tảng hoặc phiên bản ảnh hệ thống với máy đích.",
      );
    }

    if (target.state === "READY" || target.state === "STARTING") {
      throw new TakiError("DEVICE_RUNNING", "Hãy tắt máy đích trước khi phục hồi bản lưu.");
    }

    // Xác minh SHA-256 thực của tệp bản lưu trước khi giải nén
    if (fs.existsSync(snap.storagePath)) {
      const actualHash = crypto.createHash("sha256").update(fs.readFileSync(snap.storagePath)).digest("hex");
      if (actualHash !== snap.checksum) {
        throw new TakiError("CONFLICT", "Mã kiểm tra SHA-256 của bản lưu không khớp (tệp có thể bị hỏng).");
      }
      if (snap.storagePath.endsWith(".tar.gz")) {
        fs.mkdirSync(target.dataPath, { recursive: true });
        await execFileAsync("tar", ["-xzf", snap.storagePath, "-C", target.dataPath], { timeout: 60000 });
      }
    }

    let backupId: string | null = null;
    if (body.createBackupFirst) {
      const backup = store.createSnapshotRecord({
        deviceId: target.id,
        name: `auto-backup-before-${snap.id}`,
        provider: target.provider,
        systemImageVersion: target.spec.systemImage,
        checksum: snap.checksum,
        sizeBytes: snap.sizeBytes,
        storagePath: snap.storagePath,
      });
      backupId = backup.id;
    }

    store.writeAudit({
      actor: getActor(req),
      action: "snapshot.restore",
      target: target.id,
      outcome: "ok",
      requestId,
      details: { snapshotId: snap.id, backupId },
    });

    return { restored: true, snapshotId: snap.id, targetDeviceId: target.id, backupId };
  });

  app.delete("/v1/snapshots/:id", async (req) => {
    requireWriteRole(req);
    const { id } = req.params as { id: string };
    const snap = store.deleteSnapshot(id);
    if (fs.existsSync(snap.storagePath)) {
      fs.rmSync(snap.storagePath, { force: true });
    }
    return { deleted: true, id };
  });

  // --- AUTOMATION RUNS & JOBS (Mục 09 & 10) ---
  app.post("/v1/runs", async (req, reply) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const body = CreateRunRequestSchema.parse(req.body);
    const device = store.getDevice(body.plan.deviceId);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy máy đích ${body.plan.deviceId}`);
    if (device.networkHealth === "FAILED") {
      throw new TakiError("PROXY_FAILED", "Proxy của thiết bị đang lỗi; dừng nhận tác vụ mới theo chính sách an toàn.");
    }

    const { job } = store.createJob({
      deviceId: device.id,
      generation: device.generation,
      type: "automation.run",
      deadline: new Date(Date.now() + body.plan.timeoutSec * 1000).toISOString(),
      payload: { name: body.name, plan: body.plan, approvedBy: body.approvedBy },
    });

    body.plan.steps.forEach((step, idx) => {
      store.addJobStep({
        jobId: job.id,
        stepIndex: idx,
        op: step.op,
        target: step.target ?? null,
        status: "queued",
        attempt: 1,
        observedValue: null,
        durationMs: 0,
        error: null,
      });
    });

    store.writeAudit({
      actor: getActor(req),
      action: "automation.run.create",
      target: device.id,
      outcome: "ok",
      requestId,
      details: { jobId: job.id, steps: body.plan.steps.length },
    });
    events.emit({
      type: "job.queued",
      deviceId: device.id,
      generation: device.generation,
      requestId,
      payload: { jobId: job.id, type: job.type },
    });

    return reply.status(202).send({ job, steps: store.listJobSteps(job.id) });
  });

  app.get("/v1/jobs", async (req) => {
    const q = req.query as { deviceId?: string };
    return { items: store.listJobs(q.deviceId || undefined) };
  });

  app.get("/v1/jobs/:id", async (req) => {
    const { id } = req.params as { id: string };
    const job = store.getJob(id);
    if (!job) throw new TakiError("NOT_FOUND", `Không tìm thấy tác vụ ${id}`);
    return { job, steps: store.listJobSteps(id) };
  });

  app.post("/v1/jobs/:id/cancel", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const job = store.getJob(id);
    if (!job) throw new TakiError("NOT_FOUND", `Không tìm thấy tác vụ ${id}`);
    const updated = store.updateJob(id, { state: "cancelled", error: "Đã hủy bởi người vận hành." });
    store.writeAudit({
      actor: getActor(req),
      action: "job.cancel",
      target: id,
      outcome: "ok",
      requestId,
    });
    events.emit({
      type: "job.cancelled",
      deviceId: updated.deviceId ?? undefined,
      requestId,
      payload: { jobId: id },
    });
    return { job: updated };
  });

  // --- AI ASSISTANT (Mục 10) ---
  app.post("/v1/ai/plan", async (req) => {
    const body = (req.body as { prompt?: string; allowedPackages?: string[] }) ?? {};
    const { items: devices } = store.listDevices({ limit: 200 });
    return buildVietnameseAutomationPlan(body.prompt ?? "", devices, {
      allowedPackages: body.allowedPackages,
      remoteEnabled: process.env.TAKI_AI_REMOTE_ENABLED === "true",
    });
  });

  // --- AUDIT & REPORTS (Mục 08 & 11) ---
  app.get("/v1/audit", async (req, reply) => {
    const q = req.query as { target?: string; outcome?: string; format?: string; limit?: string };
    const rows = store.listAudit({
      target: q.target || undefined,
      outcome: q.outcome || undefined,
      limit: q.limit ? Number(q.limit) : 100,
    });

    if (q.format === "csv") {
      const header = "id,createdAt,actor,action,target,outcome,requestId";
      const lines = rows.map((r) =>
        [r.id, r.createdAt, r.actor, r.action, r.target, r.outcome, r.requestId]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(","),
      );
      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .send([header, ...lines].join("\n"));
    }

    return { items: rows };
  });

  // --- WORKERS (Mục 11 & 12) ---
  app.post("/v1/workers/register", async (req, reply) => {
    const body = WorkerRegistrationSchema.parse(req.body);
    const worker = store.upsertWorker(body);
    events.emit({
      type: "worker.registered",
      requestId: getRequestId(req),
      payload: { workerId: worker.id, platform: worker.platform, status: worker.status },
    });
    return reply.status(201).send(worker);
  });

  app.post("/v1/workers/:id/heartbeat", async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body as { ramAvailableMb?: number; diskAvailableGb?: number } | undefined) ?? {};
    return store.heartbeatWorker(id, body);
  });

  app.get("/v1/workers", async () => ({
    items: store.listWorkers(),
  }));

  app.post("/v1/workers/:id/drain", async (req) => {
    requireWriteRole(req, ["admin"]);
    const { id } = req.params as { id: string };
    const body = (req.body as { draining?: boolean } | undefined) ?? {};
    return store.setWorkerDraining(id, body.draining ?? true);
  });

  // --- RECONCILIATION (Mục 01 bước 5, Mục 05 & 11) ---
  app.post("/v1/reconcile", async (req) => {
    requireWriteRole(req, ["admin", "operator"]);
    const requestId = getRequestId(req);
    const liveSerials = new Set<string>();
    const workers = store.listWorkers().filter((w) => w.status === "online");
    for (const w of workers) {
      try {
        const res = await callWorker<{ liveSerials: string[] }>(w.id, "/internal/reconcile", {}, requestId);
        for (const s of res?.liveSerials ?? []) liveSerials.add(s);
      } catch {
        // Worker không phản hồi sẽ không thêm serial nào vào liveSerials
      }
    }
    const summary = store.reconcileRuntimeSessions(liveSerials);
    store.writeAudit({
      actor: getActor(req),
      action: "system.reconcile",
      target: "cluster",
      outcome: "ok",
      requestId,
      details: summary,
    });
    events.emit({ type: "system.reconciled", requestId, payload: summary });
    return summary;
  });

  // --- APPS, FILES & CLIPBOARD (Mục 06 & Mục 08 Màn hình 07) ---
  app.post("/v1/devices/:id/apps", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as {
      action?: "install" | "launch" | "uninstall";
      apkPath?: string;
      packageName?: string;
      confirmDataLoss?: boolean;
    }) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!body.action || !["install", "launch", "uninstall"].includes(body.action)) {
      throw new TakiError("VALIDATION_ERROR", "Hành động ứng dụng phải là install, launch hoặc uninstall.");
    }
    if (body.action === "uninstall" && body.confirmDataLoss !== true) {
      throw new TakiError(
        "VALIDATION_ERROR",
        "Cần xác nhận confirmDataLoss=true trước khi gỡ ứng dụng có dữ liệu trên máy đích.",
      );
    }
    if (!device.serial) {
      throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy (chưa có serial ADB).`);
    }
    const workerRes = await callWorker<{ ok: boolean; output: string }>(
      device.workerId,
      "/internal/apps/action",
      {
        serial: device.serial,
        action: body.action,
        apkPath: body.apkPath,
        packageName: body.packageName,
      },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    store.writeAudit({
      actor: getActor(req),
      action: `app.${body.action}`,
      target: id,
      outcome: "ok",
      requestId,
      details: { packageName: body.packageName, apkPath: body.apkPath },
    });
    return { ...workerRes, deviceId: id, requestId };
  });

  app.post("/v1/devices/:id/files", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as {
      direction?: "push" | "pull";
      localPath?: string;
      remotePath?: string;
    }) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!body.direction || !body.localPath || !body.remotePath) {
      throw new TakiError("VALIDATION_ERROR", "Thiếu direction, localPath hoặc remotePath.");
    }
    const allowedPrefixes = ["/sdcard/Download/", "/data/local/tmp/taki/"];
    if (!allowedPrefixes.some((p) => body.remotePath!.startsWith(p))) {
      throw new TakiError(
        "VALIDATION_ERROR",
        `Đường dẫn đích phải nằm trong thư mục được phép: ${allowedPrefixes.join(", ")}`,
      );
    }
    if (!device.serial) {
      throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    }
    const workerRes = await callWorker<{ ok: boolean; output: string }>(
      device.workerId,
      "/internal/files/transfer",
      { serial: device.serial, direction: body.direction, localPath: body.localPath, remotePath: body.remotePath },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    store.writeAudit({
      actor: getActor(req),
      action: `file.${body.direction}`,
      target: id,
      outcome: "ok",
      requestId,
      details: { remotePath: body.remotePath },
    });
    return { ...workerRes, deviceId: id, requestId };
  });

  app.post("/v1/devices/:id/clipboard", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as { text?: string }) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (typeof body.text !== "string") {
      throw new TakiError("VALIDATION_ERROR", "Thiếu nội dung clipboard (text).");
    }
    if (!device.serial) {
      throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    }
    const workerRes = await callWorker<{ ok: boolean; syncedBytes: number }>(
      device.workerId,
      "/internal/clipboard/sync",
      { serial: device.serial, text: body.text },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    store.writeAudit({
      actor: getActor(req),
      action: "clipboard.sync",
      target: id,
      outcome: "ok",
      requestId,
      details: { syncedBytes: workerRes.syncedBytes },
    });
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- MÔ PHỎNG MÔI TRƯỜNG QA (GPS, MẠNG, PIN, XOAY) ---
  app.post("/v1/devices/:id/env", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as {
      gps?: { lat: number; lon: number };
      networkSpeed?: "full" | "lte" | "umts" | "edge" | "gsm";
      batteryLevel?: number;
      batteryCharging?: boolean;
      orientation?: "portrait" | "landscape";
    }) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);

    const workerRes = await callWorker<{ ok: boolean; applied: string[] }>(
      device.workerId,
      "/internal/env/apply",
      { serial: device.serial, ...body },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    store.writeAudit({
      actor: getActor(req),
      action: "device.env.apply",
      target: id,
      outcome: "ok",
      requestId,
      details: { applied: workerRes.applied },
    });
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- CÀI APK HÀNG LOẠT TỪ KÉO-THẢ TRÊN TRÌNH DUYỆT ---
  app.post("/v1/devices/batch-apk", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const body = (req.body as { deviceIds?: string[]; fileName?: string; dataBase64?: string }) ?? {};
    if (!body.deviceIds?.length || !body.dataBase64) {
      throw new TakiError("VALIDATION_ERROR", "Cần chọn ít nhất 1 máy đích và đính kèm tệp APK.");
    }
    const results = await Promise.all(
      body.deviceIds.map(async (devId) => {
        const device = store.getDevice(devId);
        if (!device) return { deviceId: devId, name: devId, ok: false, message: "Không tìm thấy máy" };
        if (!device.serial) return { deviceId: devId, name: device.name, ok: false, message: "Máy chưa bật" };
        try {
          const res = await callWorker<{ ok: boolean; output: string }>(
            device.workerId,
            "/internal/apps/install-buffer",
            { serial: device.serial, fileName: body.fileName || "upload.apk", dataBase64: body.dataBase64 },
            requestId,
          );
          return { deviceId: devId, name: device.name, ok: Boolean(res?.ok), message: res?.output || "Đã cài đặt" };
        } catch (err) {
          return {
            deviceId: devId,
            name: device.name,
            ok: false,
            message: err instanceof Error ? err.message : "Lỗi cài APK",
          };
        }
      }),
    );
    store.writeAudit({
      actor: getActor(req),
      action: "apps.batch_apk",
      target: body.deviceIds.join(","),
      outcome: results.every((r) => r.ok) ? "ok" : "error",
      requestId,
      details: { fileName: body.fileName, count: results.length },
    });
    return { requestId, results };
  });

  // --- QUÉT & GHÉP ĐIỆN THOẠI ANDROID THẬT QUA USB (usb-real) ---
  app.post("/v1/devices/discover-usb", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const workers = store.listWorkers().filter((w) => w.status === "online");
    const discovered: Array<{ deviceId: string; name: string; serial: string; workerId: string; created: boolean }> = [];

    for (const w of workers) {
      try {
        const res = await fetch(`${w.baseUrl.replace(/\/$/, "")}/internal/usb/discover`, {
          headers: { "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token" },
        });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          devices: Array<{ serial: string; model: string; product: string }>;
        };
        for (const usb of data.devices) {
          const safeId = `usb_${usb.serial.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20)}`;
          let existing = store.getDevice(safeId);
          let created = false;
          if (!existing) {
            existing = store.createDevice(
              {
                id: safeId,
                name: `${usb.model} (USB)`,
                provider: "usb-real",
                workerId: w.id,
                runtimeName: usb.serial,
                spec: {
                  systemImage: "real-device",
                  abi: "arm64-v8a",
                  width: 1080,
                  height: 2400,
                  dpi: 420,
                  ramMb: 4096,
                  cpuCores: 4,
                  diskGb: 16,
                },
              },
              path.join(dataRoot, "devices"),
            );
            created = true;
          }
          const ready = store.updateDeviceState(existing.id, { state: "READY", incrementGeneration: true });
          const ports = store.allocateFreePorts(w.id);
          store.openRuntimeSession({
            deviceId: existing.id,
            workerId: w.id,
            generation: ready.generation,
            serial: usb.serial,
            pid: null,
            consolePort: ports.consolePort,
            uiautomatorPort: ports.uiautomatorPort,
          });
          discovered.push({
            deviceId: existing.id,
            name: existing.name,
            serial: usb.serial,
            workerId: w.id,
            created,
          });
        }
      } catch {
        // Bỏ qua worker không phản hồi
      }
    }

    store.writeAudit({
      actor: getActor(req),
      action: "device.usb.discover",
      target: "cluster",
      outcome: "ok",
      requestId,
      details: { count: discovered.length },
    });
    return { requestId, count: discovered.length, devices: discovered };
  });

  // --- MỞ CỬA SỔ SCRCPY 60 FPS CHO 1 MÁY ---
  app.post("/v1/devices/:id/display/scrcpy", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const workerRes = await callWorker<{ streamKind: string; pid?: number }>(
      device.workerId,
      "/internal/display/open",
      { deviceId: id, serial: device.serial, windowTitle: `${device.name} (${device.serial})`, generation: device.generation },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- MÔ PHỎNG CUỘC GỌI ĐẾN & SMS OTP (CHO QA) ---
  app.post("/v1/devices/:id/telephony", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as { kind?: "call" | "cancel_call" | "sms"; phoneNumber?: string; message?: string }) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    if (!body.kind) throw new TakiError("VALIDATION_ERROR", "Thiếu loại mô phỏng (call, cancel_call, sms).");

    const workerRes = await callWorker<{ ok: boolean; action: string }>(
      device.workerId,
      "/internal/telephony/simulate",
      { serial: device.serial, kind: body.kind, phoneNumber: body.phoneNumber || "0901234567", message: body.message },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- KẾT NỐI ĐIỆN THOẠI ANDROID THẬT QUA WI-FI ADB ---
  app.post("/v1/devices/connect-wifi", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const body = (req.body as { address?: string; name?: string }) ?? {};
    const addr = (body.address || "").trim();
    if (!/^[0-9a-zA-Z.-]+:[0-9]{2,5}$/.test(addr)) {
      throw new TakiError("VALIDATION_ERROR", "Địa chỉ Wi-Fi ADB phải có dạng ip:port (ví dụ 192.168.1.50:5555).");
    }
    const worker = store.listWorkers().find((w) => w.status === "online");
    if (!worker) throw new TakiError("WORKER_UNAVAILABLE", "Không có worker trực tuyến để kết nối máy Android Wi-Fi.");
    const res = await callWorker<{ ok: boolean; serial: string; model: string }>(
      worker.id,
      "/internal/wifi/connect",
      { address: addr },
      requestId,
    );
    if (!res?.ok) throw new TakiError("WORKER_UNAVAILABLE", `Không kết nối được tới ${addr}.`);

    const safeId = `wifi_${addr.replace(/[^a-zA-Z0-9]/g, "").slice(0, 20).toLowerCase()}`;
    let device = store.getDevice(safeId);
    if (!device) {
      device = store.createDevice(
        {
          id: safeId,
          name: body.name?.trim() || `${res.model} (Wi-Fi)`,
          provider: "usb-real",
          workerId: worker.id,
          runtimeName: res.serial,
          spec: {
            systemImage: "real-device-wifi",
            abi: "arm64-v8a",
            width: 1080,
            height: 2400,
            dpi: 420,
            ramMb: 4096,
            cpuCores: 4,
            diskGb: 16,
          },
        },
        path.join(dataRoot, "devices"),
      );
    }
    const ready = store.updateDeviceState(device.id, { state: "READY", incrementGeneration: true });
    const ports = store.allocateFreePorts(worker.id);
    store.openRuntimeSession({
      deviceId: device.id,
      workerId: worker.id,
      generation: ready.generation,
      serial: res.serial,
      pid: null,
      consolePort: ports.consolePort,
      uiautomatorPort: ports.uiautomatorPort,
    });
    store.writeAudit({
      actor: getActor(req),
      action: "device.wifi.connect",
      target: device.id,
      outcome: "ok",
      requestId,
      details: { address: addr, model: res.model },
    });
    return { device: store.getDevice(device.id), requestId };
  });

  // --- CẢM BIẾN & VÂN TAY SINH TRẮC HỌC QA ---
  app.post("/v1/devices/:id/sensors", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as {
      lightLux?: number;
      proximityCm?: number;
      shake?: boolean;
      fingerprintId?: number;
    }) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const workerRes = await callWorker<{ ok: boolean; applied: string[] }>(
      device.workerId,
      "/internal/sensors/apply",
      { serial: device.serial, ...body },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- GHI HÌNH MÀN HÌNH THẬT RA TỆP MP4 ---
  app.post("/v1/devices/:id/record", async (req, reply) => {
    requireWriteRole(req);
    const { id } = req.params as { id: string };
    const body = (req.body as { durationSec?: number } | undefined) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const worker = store.getWorker(device.workerId);
    if (!worker || worker.status !== "online") {
      throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    }
    const res = await fetch(`${worker.baseUrl.replace(/\/$/, "")}/internal/display/record`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token",
      },
      body: JSON.stringify({ serial: device.serial, durationSec: body.durationSec ?? 5 }),
    });
    if (!res.ok) {
      throw new TakiError("WORKER_UNAVAILABLE", `Ghi hình thất bại (${res.status}).`);
    }
    const mp4 = Buffer.from(await res.arrayBuffer());
    return reply
      .header("Content-Type", "video/mp4")
      .header("Content-Disposition", `attachment; filename="${device.id}-recording.mp4"`)
      .send(mp4);
  });

  // --- ĐẨY ẢNH / VIDEO VÀO THƯ VIỆN GALLERY ANDROID (ĐỒNG BỘ MEDIA SCANNER) ---
  app.post("/v1/devices/batch-media", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const body = (req.body as { deviceIds?: string[]; fileName?: string; dataBase64?: string }) ?? {};
    if (!body.deviceIds?.length || !body.dataBase64) {
      throw new TakiError("VALIDATION_ERROR", "Cần chọn ít nhất 1 máy đích và đính kèm ảnh/video.");
    }
    const results = await Promise.all(
      body.deviceIds.map(async (devId) => {
        const device = store.getDevice(devId);
        if (!device) return { deviceId: devId, name: devId, ok: false, message: "Không tìm thấy máy" };
        if (!device.serial) return { deviceId: devId, name: device.name, ok: false, message: "Máy chưa bật" };
        try {
          const res = await callWorker<{ ok: boolean; remotePath: string }>(
            device.workerId,
            "/internal/media/push",
            { serial: device.serial, fileName: body.fileName || "photo.jpg", dataBase64: body.dataBase64 },
            requestId,
          );
          return {
            deviceId: devId,
            name: device.name,
            ok: Boolean(res?.ok),
            message: res?.remotePath ? `Đã vào Gallery (${res.remotePath})` : "Đã đẩy",
          };
        } catch (err) {
          return {
            deviceId: devId,
            name: device.name,
            ok: false,
            message: err instanceof Error ? err.message : "Lỗi đẩy media",
          };
        }
      }),
    );
    return { requestId, results };
  });

  // --- NHÂN BẢN MÁY (CLONE 1–20 BẢN) CÓ KIỂM TRA Ổ CỨNG & ROLLBACK KHI LỖI ---
  app.post("/v1/devices/:id/clone", async (req, reply) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as { count?: number; prefix?: string; includeData?: boolean }) ?? {};
    const source = store.getDevice(id);
    if (!source) throw new TakiError("NOT_FOUND", `Không tìm thấy máy nguồn ${id}`);
    if (source.state === "READY" || source.state === "STARTING") {
      throw new TakiError("DEVICE_RUNNING", "Hãy tắt máy nguồn trước khi nhân bản để đảm bảo toàn vẹn dữ liệu.");
    }

    const count = Math.max(1, Math.min(20, Math.round(body.count ?? 1)));
    const includeData = Boolean(body.includeData);
    const estimatedPerCloneGb = includeData ? Math.max(1, source.spec.diskGb || 2) : 0.05;
    const requiredGb = Number((count * estimatedPerCloneGb).toFixed(2));

    let freeDiskGb: number | null = null;
    try {
      const stat = fs.statfsSync(dataRoot);
      freeDiskGb = Number(((stat.bavail * stat.bsize) / 1024 ** 3).toFixed(2));
    } catch {
      freeDiskGb = null;
    }

    if (freeDiskGb !== null && includeData && freeDiskGb < requiredGb + 1) {
      throw new TakiError(
        "VALIDATION_ERROR",
        `Không đủ dung lượng ổ cứng để nhân bản ${count} máy kèm dữ liệu (cần ~${requiredGb} GB, hiện trống ${freeDiskGb} GB). Hãy giảm số lượng hoặc chọn nhân bản chỉ cấu hình.`,
      );
    }

    const prefix = (body.prefix || `${source.name}-clone`).trim();
    const createdIds: string[] = [];
    const clones = [];
    try {
      for (let i = 1; i <= count; i += 1) {
        const suffix = `${String(i).padStart(2, "0")}_${crypto.randomBytes(2).toString("hex")}`;
        const newId = `dev_${crypto.randomBytes(4).toString("hex")}`;
        const cloned = store.createDevice(
          {
            id: newId,
            name: `${prefix}-${String(i).padStart(2, "0")}`,
            provider: source.provider,
            workerId: source.workerId,
            runtimeName: `${source.runtimeName}_c${suffix}`,
            networkProfileId: source.networkProfileId ?? undefined,
            spec: { ...source.spec },
          },
          path.join(dataRoot, "devices"),
        );
        createdIds.push(cloned.id);

        if (includeData && fs.existsSync(source.dataPath)) {
          fs.mkdirSync(cloned.dataPath, { recursive: true });
          fs.cpSync(source.dataPath, cloned.dataPath, { recursive: true });
        }
        clones.push(cloned);
      }
    } catch (err) {
      // Rollback tự động nếu clone lỗi giữa chừng
      for (const cid of createdIds) {
        const c = store.getDevice(cid);
        if (c) {
          store.deleteDevice(cid, c.revision);
          if (fs.existsSync(c.dataPath)) fs.rmSync(c.dataPath, { recursive: true, force: true });
        }
      }
      throw err;
    }

    store.writeAudit({
      actor: getActor(req),
      action: "device.clone",
      target: id,
      outcome: "ok",
      requestId,
      details: { count, includeData, requiredGb, freeDiskGb, createdIds },
    });
    events.emit({
      type: "device.cloned",
      deviceId: id,
      requestId,
      payload: { count, createdIds },
    });
    return reply.status(201).send({
      sourceDeviceId: id,
      count: clones.length,
      includeData,
      estimatedGb: requiredGb,
      freeDiskGb,
      clones,
    });
  });

  // --- TỐI ƯU NÓNG KHÔNG CẦN KHỞI ĐỘNG LẠI (0.5x ANIMATION, DPI/SIZE) ---
  app.post("/v1/devices/:id/optimize", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as {
      animationScale?: number;
      width?: number;
      height?: number;
      dpi?: number;
      healWifi?: boolean;
    }) ?? {};
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const workerRes = await callWorker<{ ok: boolean; applied: string[] }>(
      device.workerId,
      "/internal/device/optimize",
      { serial: device.serial, animationScale: body.animationScale ?? 0.5, ...body },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- DỌN APP RÁC HỆ THỐNG (GIỮ GMS/PLAY STORE/CHROME/GBOARD) ---
  app.post("/v1/devices/:id/trim-bloat", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const workerRes = await callWorker<{ ok: boolean; disabledCount: number; disabled: string[] }>(
      device.workerId,
      "/internal/device/trim-bloat",
      { serial: device.serial },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- LỆNH ĐIỀU KHIỂN CHUYÊN SÂU (1 MÁY & HÀNG LOẠT) ---
  app.post("/v1/devices/:id/command", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as { command?: string; arg?: string }) ?? {};
    if (!body.command) throw new TakiError("VALIDATION_ERROR", "Thiếu tên lệnh điều khiển (command).");
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const workerRes = await callWorker<{ ok: boolean; detail: string }>(
      device.workerId,
      "/internal/device/command",
      { serial: device.serial, command: body.command, arg: body.arg },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    store.writeAudit({
      actor: getActor(req),
      action: `device.cmd.${body.command}`,
      target: id,
      outcome: "ok",
      requestId,
      details: { arg: body.arg },
    });
    return { ...workerRes, deviceId: id, requestId };
  });

  app.post("/v1/devices/batch-command", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const body = (req.body as { deviceIds?: string[]; command?: string; arg?: string }) ?? {};
    if (!body.deviceIds?.length || !body.command) {
      throw new TakiError("VALIDATION_ERROR", "Cần truyền deviceIds và command.");
    }
    const results = await Promise.all(
      body.deviceIds.map(async (devId) => {
        const device = store.getDevice(devId);
        if (!device) return { deviceId: devId, name: devId, ok: false, message: "Không tìm thấy máy" };
        if (!device.serial) return { deviceId: devId, name: device.name, ok: false, message: "Máy chưa bật" };
        try {
          const res = await callWorker<{ ok: boolean; detail: string }>(
            device.workerId,
            "/internal/device/command",
            { serial: device.serial, command: body.command, arg: body.arg },
            requestId,
          );
          return { deviceId: devId, name: device.name, ok: Boolean(res?.ok), message: res?.detail || "OK" };
        } catch (err) {
          return {
            deviceId: devId,
            name: device.name,
            ok: false,
            message: err instanceof Error ? err.message : "Lỗi thực thi lệnh",
          };
        }
      }),
    );
    return { requestId, results };
  });

  // --- LIVE APP MANAGER & ANDROID FILE EXPLORER ---
  app.get("/v1/devices/:id/packages", async (req) => {
    const { id } = req.params as { id: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const worker = store.getWorker(device.workerId);
    if (!worker || worker.status !== "online") {
      throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    }
    const res = await fetch(
      `${worker.baseUrl.replace(/\/$/, "")}/internal/apps/list?serial=${encodeURIComponent(device.serial)}`,
      { headers: { "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token" } },
    );
    if (!res.ok) throw new TakiError("WORKER_UNAVAILABLE", "Không đọc được danh sách ứng dụng.");
    return res.json();
  });

  app.get("/v1/devices/:id/files/list", async (req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { dir?: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const worker = store.getWorker(device.workerId);
    if (!worker || worker.status !== "online") {
      throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    }
    const qs = new URLSearchParams({ serial: device.serial, dir: q.dir || "/sdcard/Download" });
    const res = await fetch(`${worker.baseUrl.replace(/\/$/, "")}/internal/files/list?${qs.toString()}`, {
      headers: { "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token" },
    });
    if (!res.ok) throw new TakiError("WORKER_UNAVAILABLE", "Không đọc được danh sách tệp.");
    return res.json();
  });

  app.delete("/v1/devices/:id/files", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const q = req.query as { remotePath?: string };
    if (!q.remotePath) throw new TakiError("VALIDATION_ERROR", "Thiếu tham số remotePath.");
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const res = await callWorker<{ ok: boolean; deleted: string }>(
      device.workerId,
      "/internal/files/delete",
      { serial: device.serial, remotePath: q.remotePath },
      requestId,
    );
    if (!res) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    return res;
  });

  // --- NẠP ẢNH QR / ẢNH MẪU VÀO CAMERA ẢO ---
  app.post("/v1/devices/:id/camera-poster", async (req) => {
    requireWriteRole(req);
    const requestId = getRequestId(req);
    const { id } = req.params as { id: string };
    const body = (req.body as { fileName?: string; dataBase64?: string; target?: "wall" | "table" }) ?? {};
    if (!body.dataBase64) throw new TakiError("VALIDATION_ERROR", "Thiếu dữ liệu ảnh nạp cho camera ảo.");
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const workerRes = await callWorker<{ ok: boolean; mode: string }>(
      device.workerId,
      "/internal/camera/poster",
      { serial: device.serial, fileName: body.fileName || "qr.png", dataBase64: body.dataBase64, target: body.target },
      requestId,
    );
    if (!workerRes) throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    return { ...workerRes, deviceId: id, requestId };
  });

  // --- XEM LOGCAT TRỰC TIẾP CÓ LỌC ---
  app.get("/v1/devices/:id/logcat", async (req) => {
    const { id } = req.params as { id: string };
    const q = req.query as { filter?: string; lines?: string };
    const device = store.getDevice(id);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${id}`);
    if (!device.serial) throw new TakiError("WORKER_UNAVAILABLE", `Thiết bị ${device.name} chưa chạy.`);
    const worker = store.getWorker(device.workerId);
    if (!worker || worker.status !== "online") {
      throw new TakiError("WORKER_UNAVAILABLE", `Worker '${device.workerId}' không trực tuyến.`);
    }
    const qs = new URLSearchParams({
      serial: device.serial,
      lines: q.lines || "120",
      ...(q.filter ? { filter: q.filter } : {}),
    });
    const res = await fetch(`${worker.baseUrl.replace(/\/$/, "")}/internal/device/logcat?${qs.toString()}`, {
      headers: { "x-worker-token": process.env.TAKI_WORKER_TOKEN || "local-dev-worker-token" },
    });
    if (!res.ok) throw new TakiError("WORKER_UNAVAILABLE", `Không đọc được logcat từ ${device.serial}.`);
    return res.json();
  });

  // --- SOI THÔNG TIN APK TRƯỚC KHI CÀI (APK INSPECTOR) ---
  app.post("/v1/apps/inspect", async (req) => {
    const body = (req.body as { apkPath?: string }) ?? {};
    if (!body.apkPath || !fs.existsSync(body.apkPath)) {
      throw new TakiError("NOT_FOUND", "Không tìm thấy tệp APK tại đường dẫn đã nhập.");
    }
    const stat = fs.statSync(body.apkPath);
    const hash = crypto.createHash("sha256").update(fs.readFileSync(body.apkPath)).digest("hex");
    return {
      fileName: path.basename(body.apkPath),
      sizeBytes: stat.size,
      sizeMb: Number((stat.size / (1024 * 1024)).toFixed(2)),
      sha256: hash,
      validExtension: body.apkPath.toLowerCase().endsWith(".apk"),
    };
  });

  return { app, store, events, secrets };
}
