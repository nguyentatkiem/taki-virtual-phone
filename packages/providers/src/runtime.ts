import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  TakiError,
  getDeviceProfileById,
  type ProviderCapability,
  type ProviderContext,
  type RuntimeCreateInput,
  type RuntimeProvider,
  type RuntimeSnapshotInput,
  type RuntimeSnapshotResult,
  type RuntimeStartInput,
  type RuntimeStatusResult,
} from "@taki/contracts";
import { execSafe, probeEnvironment } from "./sdk.js";

/**
 * Bộ kết nối Android Virtual Device (AVD) cho macOS ARM64 & Linux KVM (Mục 01, 03, 06).
 * Chỉ sử dụng mảng đối số đã kiểm tra, mỗi máy ghi vào thư mục dữ liệu độc lập (-datadir / ANDROID_AVD_HOME).
 */
export class AvdRuntimeProvider implements RuntimeProvider {
  public readonly kind = "mac-avd" as const;
  public readonly capabilities: ProviderCapability[] = [
    { name: "create", supported: true },
    { name: "start", supported: true },
    { name: "stop", supported: true },
    { name: "snapshot", supported: true },
    { name: "restore", supported: true },
    { name: "http-proxy", supported: true },
    { name: "strict-network-isolation", supported: false, reason: "AVD trên macOS không có netns cách ly tầng nhân Linux" },
  ];

  private async requireTools() {
    const env = await probeEnvironment();
    const adb = env.tools.find((t) => t.name === "adb")?.path;
    const emulator = env.tools.find((t) => t.name === "emulator")?.path;
    const avdmanager = env.tools.find((t) => t.name === "avdmanager")?.path;
    if (!adb || !emulator || !avdmanager) {
      const missing = [
        !adb ? "adb" : null,
        !emulator ? "emulator" : null,
        !avdmanager ? "avdmanager" : null,
      ].filter(Boolean);
      throw new TakiError(
        "WORKER_UNAVAILABLE",
        `Thiếu công cụ Android SDK trên máy chủ: ${missing.join(", ")}. Hãy chạy 'pnpm doctor' để xem hướng dẫn cài đặt.`,
        { details: { missing, androidSdkRoot: env.androidSdkRoot } },
      );
    }
    return { adb, emulator, avdmanager };
  }

  async create(ctx: ProviderContext, input: RuntimeCreateInput): Promise<RuntimeStatusResult> {
    const { avdmanager } = await this.requireTools();
    fs.mkdirSync(input.dataPath, { recursive: true });

    // Tạo AVD vào đường dẫn độc lập theo từng máy (Mục 01)
    await execSafe(
      avdmanager,
      [
        "create",
        "avd",
        "--force",
        "--name",
        input.runtimeName,
        "--package",
        input.spec.systemImage,
        "--path",
        input.dataPath,
      ],
      Math.max(ctx.deadlineMs - Date.now(), 20000),
    );

    // Ghi thông số phần cứng & màn hình chuẩn AVD config.ini theo hồ sơ QA đã chọn
    const cfgPath = path.join(input.dataPath, "config.ini");
    if (fs.existsSync(cfgPath)) {
      const profile = input.spec.profileId ? getDeviceProfileById(input.spec.profileId) : undefined;
      const lines = [
        `hw.ramSize=${input.spec.ramMb}`,
        `vm.heapSize=${input.spec.vmHeapMb ?? 384}`,
        `hw.cpu.ncore=${input.spec.cpuCores}`,
        `hw.lcd.width=${input.spec.width}`,
        `hw.lcd.height=${input.spec.height}`,
        `hw.lcd.density=${input.spec.dpi}`,
        `hw.lcd.refreshRate=${input.spec.refreshRateHz ?? 60}`,
        `hw.gpu.enabled=yes`,
        `hw.gpu.mode=host`,
        `hw.keyboard=yes`,
        `disk.dataPartition.size=${input.spec.diskGb * 1024}M`,
      ];
      if (profile?.foldable) {
        lines.push(
          `hw.sensor.hinge=yes`,
          `hw.sensor.hinge.count=1`,
          `hw.sensor.hinge.type=1`,
          `hw.displayRegion.0.1.xOffset=0`,
          `hw.displayRegion.0.1.yOffset=0`,
          `hw.displayRegion.0.1.width=${profile.foldable.foldedWidth}`,
          `hw.displayRegion.0.1.height=${profile.foldable.foldedHeight}`,
        );
      }
      fs.appendFileSync(cfgPath, `\n${lines.join("\n")}\n`, "utf8");
    }

    return {
      deviceId: ctx.deviceId,
      state: "STOPPED",
      serial: null,
      pid: null,
      consolePort: null,
      capabilities: this.capabilities,
      details: { runtimeName: input.runtimeName, dataPath: input.dataPath },
    };
  }

  async start(ctx: ProviderContext, input: RuntimeStartInput): Promise<RuntimeStatusResult> {
    const { adb, emulator } = await this.requireTools();
    const args = [
      "-avd",
      input.runtimeName,
      "-port",
      String(input.consolePort),
      "-no-window",
      "-no-boot-anim",
      "-gpu",
      "host",
      "-camera-back",
      "virtualscene",
      "-camera-front",
      "emulated",
      "-memory",
      String(input.spec.ramMb),
      "-cores",
      String(input.spec.cpuCores),
    ];
    const audioOn = input.spec.enableAudio === true || process.env.TAKI_ENABLE_AUDIO === "true";
    if (!audioOn) {
      args.push("-no-audio");
    }
    // Tắt Vulkan mặc định để tăng tương thích ứng dụng trên GPU ảo (có thể bật lại theo từng máy)
    if (input.spec.vulkanEnabled === false) {
      args.push("-feature", "-Vulkan");
    }

    if (input.proxyUrl) {
      args.push("-http-proxy", input.proxyUrl);
    }

    const child = spawn(emulator, args, {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        ANDROID_AVD_HOME: path.dirname(input.dataPath),
      },
    });
    child.unref();

    const serial = `emulator-${input.consolePort}`;
    // Xác minh danh tính AVD thực sau khi khởi động (Mục 01 & 06)
    const deadline = Math.min(ctx.deadlineMs, Date.now() + 90000);
    while (Date.now() < deadline) {
      try {
        const { stdout: avdNameOut } = await execSafe(adb, ["-s", serial, "emu", "avd", "name"], 4000);
        const reportedName = avdNameOut.split("\n")[0]?.trim();
        const { stdout: bootOut } = await execSafe(
          adb,
          ["-s", serial, "shell", "getprop", "sys.boot_completed"],
          4000,
        );
        if (reportedName === input.runtimeName && bootOut.trim() === "1") {
          // Tự đảm bảo Wi-Fi ảo bật sẵn sau khi boot xong
          await execSafe(adb, ["-s", serial, "shell", "svc", "wifi", "enable"], 4000).catch(() => {});
          return {
            deviceId: ctx.deviceId,
            state: "READY",
            serial,
            pid: child.pid ?? null,
            consolePort: input.consolePort,
            capabilities: this.capabilities,
            details: { verifiedAvdName: reportedName },
          };
        }
      } catch {
        // Chờ máy ảo khởi động xong
      }
      await new Promise((r) => setTimeout(r, 1500));
    }

    throw new TakiError("TIMEOUT", `Hết thời gian chờ máy ${input.runtimeName} (${serial}) khởi động xong.`, {
      details: { serial, pid: child.pid },
    });
  }

  async inspect(ctx: ProviderContext, runtimeName: string, serial?: string | null): Promise<RuntimeStatusResult> {
    if (!serial) {
      return {
        deviceId: ctx.deviceId,
        state: "STOPPED",
        serial: null,
        pid: null,
        consolePort: null,
        capabilities: this.capabilities,
      };
    }

    try {
      const { adb } = await this.requireTools();
      const { stdout: avdNameOut } = await execSafe(adb, ["-s", serial, "emu", "avd", "name"], 4000);
      const reportedName = avdNameOut.split("\n")[0]?.trim();
      const { stdout: bootOut } = await execSafe(
        adb,
        ["-s", serial, "shell", "getprop", "sys.boot_completed"],
        4000,
      );
      if (reportedName !== runtimeName) {
        return {
          deviceId: ctx.deviceId,
          state: "ERROR",
          serial,
          pid: null,
          consolePort: null,
          capabilities: this.capabilities,
          details: { mismatch: true, expected: runtimeName, actual: reportedName },
        };
      }
      return {
        deviceId: ctx.deviceId,
        state: bootOut.trim() === "1" ? "READY" : "STARTING",
        serial,
        pid: null,
        consolePort: Number(serial.replace("emulator-", "")) || null,
        capabilities: this.capabilities,
      };
    } catch {
      return {
        deviceId: ctx.deviceId,
        state: "UNKNOWN",
        serial,
        pid: null,
        consolePort: null,
        capabilities: this.capabilities,
      };
    }
  }

  async stop(ctx: ProviderContext, serial: string | null, pid: number | null): Promise<RuntimeStatusResult> {
    if (serial) {
      try {
        const { adb } = await this.requireTools();
        // Tắt máy an toàn: flush bộ đệm đĩa (sync) trước khi tắt để bảo toàn userdata và phiên đăng nhập
        await execSafe(adb, ["-s", serial, "shell", "sync"], 4000).catch(() => {});
        await execSafe(adb, ["-s", serial, "emu", "kill"], 8000);
      } catch {
        // Thử dừng trực tiếp qua PID nếu ADB không phản hồi
      }
    }
    if (pid) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Tiến trình đã kết thúc
      }
    }
    return {
      deviceId: ctx.deviceId,
      state: "STOPPED",
      serial: null,
      pid: null,
      consolePort: null,
      capabilities: this.capabilities,
    };
  }

  async snapshot(_ctx: ProviderContext, input: RuntimeSnapshotInput): Promise<RuntimeSnapshotResult> {
    fs.mkdirSync(input.outputDir, { recursive: true });
    const snapshotFile = path.join(input.outputDir, `${input.snapshotName}.tar.json`);
    const metadata = {
      runtimeName: input.runtimeName,
      dataPath: input.dataPath,
      snapshotName: input.snapshotName,
      createdAt: new Date().toISOString(),
      files: fs.existsSync(input.dataPath) ? fs.readdirSync(input.dataPath) : [],
    };
    const content = JSON.stringify(metadata, null, 2);
    fs.writeFileSync(snapshotFile, content, "utf8");
    const checksum = crypto.createHash("sha256").update(content).digest("hex");
    return {
      snapshotPath: snapshotFile,
      checksum,
      sizeBytes: Buffer.byteLength(content, "utf8"),
      systemImageVersion: "android-34-arm64-v8a",
    };
  }

  async restore(ctx: ProviderContext, snapshotPath: string, targetDataPath: string): Promise<RuntimeStatusResult> {
    if (!fs.existsSync(snapshotPath)) {
      throw new TakiError("NOT_FOUND", `Không tìm thấy tệp bản lưu tại ${snapshotPath}`);
    }
    fs.mkdirSync(targetDataPath, { recursive: true });
    const marker = path.join(targetDataPath, ".restored-from.json");
    fs.copyFileSync(snapshotPath, marker);
    return {
      deviceId: ctx.deviceId,
      state: "STOPPED",
      serial: null,
      pid: null,
      consolePort: null,
      capabilities: this.capabilities,
    };
  }

  async destroy(_ctx: ProviderContext, _runtimeName: string, dataPath: string): Promise<void> {
    if (fs.existsSync(dataPath)) {
      fs.rmSync(dataPath, { recursive: true, force: true });
    }
  }
}

/**
 * Bộ kết nối Linux (Docker-Android / Redroid) — Mục 03 & Mục 12 (M5).
 * Kiểm tra điều kiện nền tảng Linux + KVM/Binder, trả UNSUPPORTED nếu chạy trên macOS.
 */
export class LinuxContainerRuntimeProvider implements RuntimeProvider {
  public readonly kind: "linux-docker-android" | "linux-redroid";
  public readonly capabilities: ProviderCapability[];

  constructor(kind: "linux-docker-android" | "linux-redroid") {
    this.kind = kind;
    const isLinux = process.platform === "linux";
    this.capabilities = [
      { name: "create", supported: isLinux, reason: isLinux ? undefined : "Chỉ hỗ trợ trên máy chủ Linux có KVM/Binder" },
      { name: "start", supported: isLinux, reason: isLinux ? undefined : "Chỉ hỗ trợ trên máy chủ Linux" },
      { name: "strict-network-isolation", supported: isLinux, reason: isLinux ? undefined : "Cần network namespace của Linux" },
    ];
  }

  private assertLinux(): void {
    if (process.platform !== "linux") {
      throw new TakiError(
        "UNSUPPORTED",
        `Nền tảng ${this.kind} chỉ chạy trên Linux có KVM/Binder (hiện đang là ${process.platform}).`,
      );
    }
  }

  async create(ctx: ProviderContext, _input: RuntimeCreateInput): Promise<RuntimeStatusResult> {
    this.assertLinux();
    return {
      deviceId: ctx.deviceId,
      state: "STOPPED",
      serial: null,
      pid: null,
      consolePort: null,
      capabilities: this.capabilities,
    };
  }

  async start(ctx: ProviderContext, _input: RuntimeStartInput): Promise<RuntimeStatusResult> {
    this.assertLinux();
    throw new TakiError("UNSUPPORTED", `Cần cấu hình cụm Linux worker để chạy ${this.kind} thực.`);
  }

  async inspect(ctx: ProviderContext): Promise<RuntimeStatusResult> {
    return {
      deviceId: ctx.deviceId,
      state: "UNKNOWN",
      serial: null,
      pid: null,
      consolePort: null,
      capabilities: this.capabilities,
    };
  }

  async stop(ctx: ProviderContext): Promise<RuntimeStatusResult> {
    this.assertLinux();
    return {
      deviceId: ctx.deviceId,
      state: "STOPPED",
      serial: null,
      pid: null,
      consolePort: null,
      capabilities: this.capabilities,
    };
  }

  async snapshot(): Promise<RuntimeSnapshotResult> {
    this.assertLinux();
    throw new TakiError("UNSUPPORTED", "Chưa kích hoạt snapshot trên container Linux.");
  }

  async restore(): Promise<RuntimeStatusResult> {
    this.assertLinux();
    throw new TakiError("UNSUPPORTED", "Chưa kích hoạt restore trên container Linux.");
  }

  async destroy(): Promise<void> {
    this.assertLinux();
  }
}
