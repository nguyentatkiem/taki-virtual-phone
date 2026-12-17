import { AutomationPlanSchema, TakiError, type AutomationPlan, type DeviceRecord } from "@taki/contracts";
import { redactSecrets } from "./secrets.js";

export interface AiPlanProposal {
  provider: "local-rule" | "remote-disabled";
  previewRedactedPayload: Record<string, unknown>;
  plan: AutomationPlan;
  warnings: string[];
}

/**
 * Trợ lý AI nhận lệnh tiếng Việt -> Kế hoạch kiểm thử có cấu trúc (Mục 10).
 * - Mặc định TẮT AI từ xa (`TAKI_AI_REMOTE_ENABLED !== "true"`).
 * - Xem văn bản trên màn hình là dữ liệu, KHÔNG sinh lệnh hệ thống tùy ý.
 * - Mọi kế hoạch đều phải qua kiểm tra schema `AutomationPlanSchema` và chỉ dùng gói ứng dụng được phép.
 */
export function buildVietnameseAutomationPlan(
  prompt: string,
  devices: DeviceRecord[],
  opts?: { allowedPackages?: string[]; remoteEnabled?: boolean },
): AiPlanProposal {
  const allowedPackages = opts?.allowedPackages ?? ["vn.taki.sampleapp"];
  const normalized = prompt.trim();
  if (!normalized) {
    throw new TakiError("VALIDATION_ERROR", "Vui lòng nhập yêu cầu tiếng Việt cho trợ lý AI.");
  }

  // Xác định máy đích từ tên hiển thị (TAKI-01, TAKI-02) hoặc mã thiết bị (dev_a, dev_b)
  const targetDevice = devices.find(
    (d) =>
      normalized.toLowerCase().includes(d.name.toLowerCase()) ||
      normalized.toLowerCase().includes(d.id.toLowerCase()),
  );

  if (!targetDevice) {
    throw new TakiError(
      "VALIDATION_ERROR",
      "Không xác định được máy đích trong câu lệnh. Hãy nêu rõ tên máy (ví dụ: TAKI-01 hoặc TAKI-02).",
    );
  }

  // Phát hiện số lần tăng bộ đếm (ví dụ: "tăng bộ đếm lên 3")
  const countMatch = normalized.match(/(?:lên|tới|bằng|(\d+)\s*lần)\s*(\d+)?/i);
  const targetCount = Number(countMatch?.[2] || countMatch?.[1] || 3);
  const clampedCount = Math.max(1, Math.min(20, Number.isFinite(targetCount) ? targetCount : 3));

  const shouldRelaunch = /mở lại|khởi động lại ứng dụng|mất số/i.test(normalized);
  const textMatch = normalized.match(/nhập\s+["“]([^"”]+)["”]/i);

  const steps: AutomationPlan["steps"] = [
    { op: "launchApp", target: allowedPackages[0], timeoutMs: 15000 },
  ];

  if (textMatch?.[1]) {
    steps.push({ op: "inputText", target: "input_note", value: textMatch[1], timeoutMs: 8000 });
  }

  if (/bộ đếm|tăng/i.test(normalized)) {
    steps.push({ op: "assertText", target: "counter", value: "0", timeoutMs: 8000 });
    for (let i = 1; i <= clampedCount; i += 1) {
      steps.push({ op: "tap", target: "increment", timeoutMs: 5000 });
      steps.push({ op: "assertText", target: "counter", value: String(i), timeoutMs: 5000 });
    }
  }

  if (shouldRelaunch) {
    steps.push({ op: "relaunchApp", target: allowedPackages[0], timeoutMs: 15000 });
    steps.push({ op: "assertText", target: "counter", value: String(clampedCount), timeoutMs: 10000 });
  }

  const plan = AutomationPlanSchema.parse({
    deviceId: targetDevice.id,
    maxSteps: Math.max(steps.length + 2, 12),
    timeoutSec: 90,
    allowedPackages,
    preconditions: [
      `Máy ${targetDevice.name} (${targetDevice.id}) ở trạng thái READY`,
      `Gói ứng dụng được phép: ${allowedPackages.join(", ")}`,
    ],
    expectedOutcome: shouldRelaunch
      ? `Bộ đếm trên ${targetDevice.name} đạt ${clampedCount} và giữ nguyên sau khi mở lại ứng dụng.`
      : `Hoàn tất ${steps.length} bước kiểm thử trên ${targetDevice.name}.`,
    steps,
  });

  const warnings: string[] = [];
  if (!opts?.remoteEnabled) {
    warnings.push("AI từ xa đang TẮT theo mặc định bảo mật. Kế hoạch được lập cục bộ không gửi dữ liệu ra ngoài.");
  }

  return {
    provider: "local-rule",
    previewRedactedPayload: {
      prompt: redactSecrets(normalized),
      deviceId: targetDevice.id,
      deviceName: targetDevice.name,
      allowedPackages,
    },
    plan,
    warnings,
  };
}
