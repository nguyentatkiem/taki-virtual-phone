import type {
  AutomationPlan,
  CreateDeviceRequest,
  CreateNetworkProfileRequest,
} from "./schemas.js";

/**
 * Dữ liệu mẫu chuẩn theo Bảng 01 & Mục 10 dùng cho kiểm thử hợp đồng và bài chạy xuyên suốt.
 */
export const SAMPLE_DEVICES: Record<"dev_a" | "dev_b", CreateDeviceRequest> = {
  dev_a: {
    id: "dev_a",
    name: "TAKI-01",
    provider: "mac-avd",
    runtimeName: "taki_a",
    networkProfileId: "qa_a",
    spec: {
      systemImage: "system-images;android-34;google_apis;arm64-v8a",
      abi: "arm64-v8a",
      width: 720,
      height: 1280,
      dpi: 320,
      ramMb: 4096,
      cpuCores: 4,
      diskGb: 12,
    },
  },
  dev_b: {
    id: "dev_b",
    name: "TAKI-02",
    provider: "mac-avd",
    runtimeName: "taki_b",
    networkProfileId: "qa_b",
    spec: {
      systemImage: "system-images;android-34;google_apis;arm64-v8a",
      abi: "arm64-v8a",
      width: 720,
      height: 1280,
      dpi: 320,
      ramMb: 4096,
      cpuCores: 4,
      diskGb: 12,
    },
  },
};

export const SAMPLE_NETWORK_PROFILES: Record<"qa_a" | "qa_b", CreateNetworkProfileRequest> = {
  qa_a: {
    id: "qa_a",
    name: "Proxy thử nghiệm QA-A",
    protocol: "http",
    host: "127.0.0.1",
    port: 18081,
    notes: "Proxy thử nghiệm riêng cho máy A (TAKI-01)",
  },
  qa_b: {
    id: "qa_b",
    name: "Proxy thử nghiệm QA-B",
    protocol: "http",
    host: "127.0.0.1",
    port: 18082,
    notes: "Proxy thử nghiệm riêng cho máy B (TAKI-02)",
  },
};

export const SAMPLE_AUTOMATION_PLAN_B: AutomationPlan = {
  deviceId: "dev_b",
  maxSteps: 12,
  timeoutSec: 90,
  allowedPackages: ["vn.taki.sampleapp"],
  preconditions: ["Máy TAKI-02 đang ở trạng thái READY", "Ứng dụng mẫu vn.taki.sampleapp đã cài đặt"],
  expectedOutcome: "Bộ đếm trên TAKI-02 đạt 3 và giữ nguyên 3 sau khi mở lại ứng dụng; TAKI-01 vẫn bằng 0.",
  steps: [
    { op: "launchApp", target: "vn.taki.sampleapp", timeoutMs: 15000 },
    { op: "assertText", target: "counter", value: "0", timeoutMs: 10000 },
    { op: "tap", target: "increment", timeoutMs: 5000 },
    { op: "assertText", target: "counter", value: "1", timeoutMs: 5000 },
    { op: "tap", target: "increment", timeoutMs: 5000 },
    { op: "assertText", target: "counter", value: "2", timeoutMs: 5000 },
    { op: "tap", target: "increment", timeoutMs: 5000 },
    { op: "assertText", target: "counter", value: "3", timeoutMs: 5000 },
    { op: "relaunchApp", target: "vn.taki.sampleapp", timeoutMs: 15000 },
    { op: "assertText", target: "counter", value: "3", timeoutMs: 10000 },
  ],
};
