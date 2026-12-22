import { describe, expect, it } from "vitest";
import {
  AutomationPlanSchema,
  CreateDeviceRequestSchema,
  CreateNetworkProfileRequestSchema,
  DEVICE_PROFILES_27,
  SAMPLE_AUTOMATION_PLAN_B,
  SAMPLE_DEVICES,
  SAMPLE_NETWORK_PROFILES,
  TakiError,
  getDeviceProfileById,
} from "@taki/contracts";
import {
  buildVietnameseAutomationPlan,
  mapNormalizedToDeviceCoords,
  redactSecrets,
} from "@taki/providers";

describe("Kiểm thử hợp đồng (@taki/contracts & @taki/providers)", () => {
  it("xác thực dữ liệu mẫu TAKI-01 và TAKI-02 đúng Bảng 01", () => {
    const devA = CreateDeviceRequestSchema.parse(SAMPLE_DEVICES.dev_a);
    const devB = CreateDeviceRequestSchema.parse(SAMPLE_DEVICES.dev_b);
    expect(devA.id).toBe("dev_a");
    expect(devA.name).toBe("TAKI-01");
    expect(devB.id).toBe("dev_b");
    expect(devB.name).toBe("TAKI-02");

    const qaA = CreateNetworkProfileRequestSchema.parse(SAMPLE_NETWORK_PROFILES.qa_a);
    const qaB = CreateNetworkProfileRequestSchema.parse(SAMPLE_NETWORK_PROFILES.qa_b);
    expect(qaA.port).toBe(18081);
    expect(qaB.port).toBe(18082);

    const plan = AutomationPlanSchema.parse(SAMPLE_AUTOMATION_PLAN_B);
    expect(plan.deviceId).toBe("dev_b");
    expect(plan.steps.length).toBeGreaterThanOrEqual(8);
  });

  it("quy đổi tọa độ chuẩn hóa [0..1] chính xác tại bốn góc, tâm và bỏ vùng viền đen", () => {
    const screen = { width: 720, height: 1280 };
    expect(mapNormalizedToDeviceCoords(0, 0, screen)).toEqual({ x: 0, y: 0 });
    expect(mapNormalizedToDeviceCoords(1, 1, screen)).toEqual({ x: 720, y: 1280 });
    expect(mapNormalizedToDeviceCoords(0.5, 0.5, screen)).toEqual({ x: 360, y: 640 });
    // Có viền đen 10% bên trái và 10% bên phải (activeWidth = 0.8)
    expect(
      mapNormalizedToDeviceCoords(0.5, 0.5, screen, {
        offsetX: 0.1,
        offsetY: 0,
        activeWidth: 0.8,
        activeHeight: 1,
      }),
    ).toEqual({ x: 360, y: 640 });
  });

  it("che toàn bộ bí mật/mật khẩu khỏi URL và JSON trước khi ghi log", () => {
    const raw = 'Proxy http://admin:superSecret123@10.0.0.1:8080 {"password":"myPassword!","token":"abc999"}';
    const safe = redactSecrets(raw, ["superSecret123"]);
    expect(safe).not.toContain("superSecret123");
    expect(safe).not.toContain("myPassword!");
    expect(safe).not.toContain("abc999");
    expect(safe).toContain("***REDACTED***");
  });

  it("chuyển câu lệnh tiếng Việt thành kế hoạch kiểm thử có cấu trúc và không sinh lệnh shell", () => {
    const mockDevices = [
      {
        id: "dev_b",
        name: "TAKI-02",
        provider: "mac-avd" as const,
        workerId: "worker-mac-local",
        runtimeName: "taki_b",
        dataPath: "/tmp/dev_b",
        spec: {
          systemImage: "system-images;android-34;google_apis;arm64-v8a",
          abi: "arm64-v8a" as const,
          width: 720,
          height: 1280,
          dpi: 320,
          ramMb: 4096,
          cpuCores: 4,
          diskGb: 12,
        },
        state: "READY" as const,
        networkHealth: "HEALTHY" as const,
        generation: 1,
        revision: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    const proposal = buildVietnameseAutomationPlan(
      "Trên TAKI-02, mở ứng dụng thử, tăng bộ đếm lên 3 và báo cho tôi nếu mở lại mà mất số",
      mockDevices,
      { remoteEnabled: false },
    );
    expect(proposal.provider).toBe("local-rule");
    expect(proposal.plan.deviceId).toBe("dev_b");
    expect(proposal.plan.steps.some((s) => s.op === "relaunchApp")).toBe(true);
    expect(proposal.plan.steps.some((s) => s.op === "assertText" && s.value === "3")).toBe(true);
  });

  it("ánh xạ đúng mã lỗi HTTP chuẩn Mục 09", () => {
    expect(new TakiError("FORBIDDEN", "cấm").statusCode).toBe(403);
    expect(new TakiError("STALE_REVISION", "cũ").statusCode).toBe(409);
    expect(new TakiError("VALIDATION_ERROR", "sai").statusCode).toBe(422);
    expect(new TakiError("WORKER_UNAVAILABLE", "bận").statusCode).toBe(503);
  });

  it("cung cấp đủ 27 hồ sơ QA chuẩn AVD trải đủ 5 nhóm (Phone, Compact, Foldable, Tablet, Gaming)", () => {
    expect(DEVICE_PROFILES_27.length).toBe(27);
    const categories = new Set(DEVICE_PROFILES_27.map((p) => p.category));
    expect(categories).toEqual(new Set(["phone", "compact", "foldable", "tablet", "gaming"]));
    expect(getDeviceProfileById("pixel_9_pro_fold")?.foldable).toBeDefined();
    expect(getDeviceProfileById("vertical_app_720x1600")?.height).toBe(1600);
  });
});
