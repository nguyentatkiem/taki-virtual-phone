import { spawn, type ChildProcess } from "node:child_process";
import {
  TakiError,
  type DisplayOpenResult,
  type DisplayProvider,
  type ProviderCapability,
  type ProviderContext,
  type TouchInputRequest,
} from "@taki/contracts";
import { execSafe, probeEnvironment } from "./sdk.js";

/**
 * Quy đổi tọa độ chuẩn hóa [0..1] sang tọa độ pixel thực của thiết bị, loại bỏ vùng viền đen (Mục 04 & 06).
 */
export function mapNormalizedToDeviceCoords(
  normX: number,
  normY: number,
  screen: { width: number; height: number },
  letterbox?: { offsetX: number; offsetY: number; activeWidth: number; activeHeight: number },
): { x: number; y: number } {
  let effX = normX;
  let effY = normY;
  if (letterbox && letterbox.activeWidth > 0 && letterbox.activeHeight > 0) {
    effX = (normX - letterbox.offsetX) / letterbox.activeWidth;
    effY = (normY - letterbox.offsetY) / letterbox.activeHeight;
  }
  const clampedX = Math.max(0, Math.min(1, effX));
  const clampedY = Math.max(0, Math.min(1, effY));
  return {
    x: Math.round(clampedX * screen.width),
    y: Math.round(clampedY * screen.height),
  };
}

/**
 * Bộ kết nối hiển thị và điều khiển qua scrcpy + ADB input (Mục 02, 04, 06).
 */
export class ScrcpyDisplayProvider implements DisplayProvider {
  public readonly capabilities: ProviderCapability[] = [
    { name: "scrcpy-window", supported: true },
    { name: "touch-input", supported: true },
    { name: "vietnamese-text", supported: true },
    { name: "rotation-frame-version", supported: true },
  ];

  private readonly sessions = new Map<
    string,
    { proc?: ChildProcess; width: number; height: number; frameVersion: number }
  >();

  async open(ctx: ProviderContext, serial: string, windowTitle: string): Promise<DisplayOpenResult> {
    const env = await probeEnvironment();
    const scrcpyBin = env.tools.find((t) => t.name === "scrcpy")?.path;
    if (!scrcpyBin) {
      throw new TakiError(
        "UNSUPPORTED",
        "Chưa cài scrcpy trên máy chủ. Cài bằng `brew install scrcpy` để mở màn hình điều khiển.",
      );
    }

    // Truyền mảng đối số an toàn (Mục 06)
    const proc = spawn(scrcpyBin, ["--serial", serial, "--window-title", windowTitle], {
      detached: true,
      stdio: "ignore",
    });
    proc.unref();

    const state = { proc, width: 720, height: 1280, frameVersion: 1 };
    this.sessions.set(ctx.deviceId, state);

    return {
      streamKind: "scrcpy-window",
      pid: proc.pid,
      width: state.width,
      height: state.height,
      frameVersion: state.frameVersion,
    };
  }

  async resize(ctx: ProviderContext, width: number, height: number): Promise<{ frameVersion: number }> {
    const existing = this.sessions.get(ctx.deviceId) ?? { width, height, frameVersion: 0 };
    existing.width = width;
    existing.height = height;
    existing.frameVersion += 1;
    this.sessions.set(ctx.deviceId, existing);
    return { frameVersion: existing.frameVersion };
  }

  async input(
    ctx: ProviderContext,
    serial: string,
    input: TouchInputRequest,
    screenSize: { width: number; height: number },
  ): Promise<{ accepted: boolean; mappedX?: number; mappedY?: number; latencyMs: number }> {
    const started = performance.now();
    const existing = this.sessions.get(ctx.deviceId);
    // Loại bỏ cú chạm từ khung hình cũ khi xoay màn hình (Mục 06)
    if (existing && input.frameVersion > 0 && input.frameVersion < existing.frameVersion) {
      throw new TakiError("STALE_GENERATION", "Bỏ qua cú chạm từ phiên bản khung hình cũ sau khi xoay màn hình.");
    }

    const env = await probeEnvironment();
    const adbBin = env.tools.find((t) => t.name === "adb")?.path;
    if (!adbBin) {
      throw new TakiError("WORKER_UNAVAILABLE", "Không tìm thấy adb để gửi sự kiện điều khiển tới thiết bị.");
    }

    if (input.kind === "tap" && input.x !== undefined && input.y !== undefined) {
      const { x, y } = mapNormalizedToDeviceCoords(input.x, input.y, screenSize);
      await execSafe(adbBin, ["-s", serial, "shell", "input", "tap", String(x), String(y)], 5000);
      return { accepted: true, mappedX: x, mappedY: y, latencyMs: Math.round(performance.now() - started) };
    }

    if (
      input.kind === "swipe" &&
      input.x !== undefined &&
      input.y !== undefined &&
      input.endX !== undefined &&
      input.endY !== undefined
    ) {
      const start = mapNormalizedToDeviceCoords(input.x, input.y, screenSize);
      const end = mapNormalizedToDeviceCoords(input.endX, input.endY, screenSize);
      const dur = String(input.durationMs ?? 250);
      await execSafe(
        adbBin,
        ["-s", serial, "shell", "input", "swipe", String(start.x), String(start.y), String(end.x), String(end.y), dur],
        6000,
      );
      return { accepted: true, mappedX: end.x, mappedY: end.y, latencyMs: Math.round(performance.now() - started) };
    }

    if (input.kind === "key" && input.keyCode) {
      await execSafe(adbBin, ["-s", serial, "shell", "input", "keyevent", input.keyCode], 5000);
      return { accepted: true, latencyMs: Math.round(performance.now() - started) };
    }

    if (input.kind === "text" && input.text !== undefined) {
      // Dùng broadcast/clipboard an toàn cho tiếng Việt Unicode (Mục 06)
      const encoded = Buffer.from(input.text, "utf8").toString("base64");
      await execSafe(
        adbBin,
        ["-s", serial, "shell", "am", "broadcast", "-a", "vn.taki.INPUT_B64", "--es", "text_b64", encoded],
        5000,
      );
      return { accepted: true, latencyMs: Math.round(performance.now() - started) };
    }

    if (input.kind === "pinch_in" || input.kind === "pinch_out") {
      const keyCode = input.kind === "pinch_out" ? "KEYCODE_ZOOM_IN" : "KEYCODE_ZOOM_OUT";
      await execSafe(adbBin, ["-s", serial, "shell", "input", "keyevent", keyCode], 5000);
      return { accepted: true, latencyMs: Math.round(performance.now() - started) };
    }

    throw new TakiError("VALIDATION_ERROR", "Thiếu tham số tọa độ hoặc nội dung cho thao tác điều khiển.");
  }

  async close(ctx: ProviderContext): Promise<void> {
    const existing = this.sessions.get(ctx.deviceId);
    if (existing?.proc?.pid) {
      try {
        process.kill(existing.proc.pid, "SIGTERM");
      } catch {
        // Tiến trình đã đóng
      }
    }
    this.sessions.delete(ctx.deviceId);
  }
}
