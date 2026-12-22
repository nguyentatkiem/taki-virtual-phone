import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { probeEnvironment, type EnvironmentReport } from "./sdk.js";

export interface DiagnosticProbe {
  id: string;
  category: "host" | "sdk" | "ports" | "storage" | "tools";
  name: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export interface DeepDiagnosticReport {
  generatedAt: string;
  summary: { total: number; pass: number; warn: number; fail: number };
  environment: EnvironmentReport;
  probes: DiagnosticProbe[];
}

async function checkPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, "127.0.0.1");
  });
}

/**
 * Bộ chẩn đoán sâu ~30 mục (Host, SDK, Giấy phép, Ảnh hệ thống, Cổng 5554–5564 & 8201–8208, Ổ đĩa).
 */
export async function runDeepDiagnostics(opts?: {
  sdkPath?: string;
  avdStorageDir?: string;
}): Promise<DeepDiagnosticReport> {
  const env = await probeEnvironment(opts?.sdkPath);
  const probes: DiagnosticProbe[] = [];

  // 1. Host probes
  probes.push({
    id: "host.platform",
    category: "host",
    name: "Hệ điều hành & Kiến trúc CPU",
    status: "pass",
    detail: `${env.platform} (${env.arch}) • ${os.cpus().length} CPU cores`,
  });
  probes.push({
    id: "host.ram",
    category: "host",
    name: "Dung lượng RAM máy chủ",
    status: env.totalMemoryGb >= 16 ? "pass" : env.totalMemoryGb >= 8 ? "warn" : "fail",
    detail: `${env.totalMemoryGb} GB RAM (khuyến nghị >= 16 GB cho nhiều máy)`,
  });
  probes.push({
    id: "host.accel",
    category: "host",
    name: "Tăng tốc ảo hóa phần cứng (Hypervisor / KVM)",
    status: env.accelCheck.ok ? "pass" : "fail",
    detail: env.accelCheck.output.replace(/\s+/g, " ").slice(0, 140),
  });

  // 2. Storage probes
  const targetDir = opts?.avdStorageDir || path.join(os.homedir(), ".android", "avd");
  probes.push({
    id: "storage.cwd",
    category: "storage",
    name: "Dung lượng trống phân vùng làm việc",
    status: env.freeDiskGb === null ? "warn" : env.freeDiskGb >= 20 ? "pass" : env.freeDiskGb >= 8 ? "warn" : "fail",
    detail: env.freeDiskGb !== null ? `${env.freeDiskGb} GB trống` : "Không đọc được dung lượng trống",
  });
  let avdFreeGb: number | null = null;
  try {
    const checkDir = fs.existsSync(targetDir) ? targetDir : os.homedir();
    const st = fs.statfsSync(checkDir);
    avdFreeGb = Number(((st.bavail * st.bsize) / 1024 ** 3).toFixed(2));
  } catch {
    avdFreeGb = null;
  }
  probes.push({
    id: "storage.avd_dir",
    category: "storage",
    name: "Thư mục lưu dữ liệu AVD",
    status: avdFreeGb !== null && avdFreeGb >= 10 ? "pass" : "warn",
    detail: `${targetDir} (${avdFreeGb ?? "?"} GB trống)`,
  });

  // 3. SDK & Licenses & System Image integrity
  probes.push({
    id: "sdk.root",
    category: "sdk",
    name: "Đường dẫn ANDROID_SDK_ROOT",
    status: env.androidSdkRoot ? "pass" : "fail",
    detail: env.androidSdkRoot ?? "Chưa phát hiện thư mục Android SDK",
  });

  const licenseDir = env.androidSdkRoot ? path.join(env.androidSdkRoot, "licenses") : null;
  const hasLicenses = Boolean(licenseDir && fs.existsSync(licenseDir) && fs.readdirSync(licenseDir).length > 0);
  probes.push({
    id: "sdk.licenses",
    category: "sdk",
    name: "Giấy phép Android SDK đã chấp thuận",
    status: hasLicenses ? "pass" : "warn",
    detail: hasLicenses ? `Đã ký trong ${licenseDir}` : "Chưa thấy tệp giấy phép (chạy sdkmanager --licenses)",
  });

  probes.push({
    id: "sdk.images",
    category: "sdk",
    name: "Ảnh hệ thống Android đã cài",
    status: env.systemImages.length > 0 ? "pass" : "fail",
    detail: env.systemImages.length > 0 ? env.systemImages.join(", ") : "Chưa cài system-image",
  });

  // Kiểm tra toàn vẹn tệp lõi của ảnh hệ thống đầu tiên
  if (env.androidSdkRoot && env.systemImages.length > 0) {
    const parts = env.systemImages[0].split(";");
    const imgDir = path.join(env.androidSdkRoot, ...parts);
    for (const coreFile of ["system.img", "kernel-ranchu", "ramdisk.img", "vendor.img"]) {
      const exists = fs.existsSync(path.join(imgDir, coreFile));
      probes.push({
        id: `sdk.img.${coreFile}`,
        category: "sdk",
        name: `Tính toàn vẹn ảnh (${coreFile})`,
        status: exists ? "pass" : "fail",
        detail: exists ? `OK (${path.join(imgDir, coreFile)})` : `Thiếu tệp ${coreFile}`,
      });
    }
  }

  // 4. External tool probes
  for (const t of env.tools) {
    const optional = t.name === "gost" || t.name === "appium";
    probes.push({
      id: `tool.${t.name}`,
      category: "tools",
      name: `Công cụ ${t.name}`,
      status: t.found ? "pass" : optional ? "warn" : "fail",
      detail: t.found ? `${t.path} (${t.version || "ok"})` : t.remediation,
    });
  }

  // 5. Port probes (console 5554..5564 + UiAutomator2 8201..8208)
  const consolePorts = [5554, 5556, 5558, 5560, 5562, 5564];
  const uiPorts = [8201, 8202, 8203, 8204, 8205, 8206, 8207, 8208];
  for (const p of consolePorts) {
    const free = await checkPortFree(p);
    probes.push({
      id: `port.console.${p}`,
      category: "ports",
      name: `Cổng Console AVD ${p}`,
      status: free ? "pass" : "warn",
      detail: free ? "Trống (sẵn sàng cấp phát)" : "Đang được sử dụng (có AVD hoặc tiến trình khác)",
    });
  }
  for (const p of uiPorts) {
    const free = await checkPortFree(p);
    probes.push({
      id: `port.ui.${p}`,
      category: "ports",
      name: `Cổng UiAutomator2 ${p}`,
      status: free ? "pass" : "warn",
      detail: free ? "Trống" : "Đang bận",
    });
  }

  const summary = {
    total: probes.length,
    pass: probes.filter((p) => p.status === "pass").length,
    warn: probes.filter((p) => p.status === "warn").length,
    fail: probes.filter((p) => p.status === "fail").length,
  };

  return {
    generatedAt: new Date().toISOString(),
    summary,
    environment: env,
    probes,
  };
}

export function renderDiagnosticsHtml(report: DeepDiagnosticReport): string {
  const rows = report.probes
    .map(
      (p) =>
        `<tr><td><code>${p.id}</code></td><td>${p.category}</td><td>${p.name}</td><td class="${p.status}">${p.status.toUpperCase()}</td><td>${p.detail.replace(/</g, "&lt;")}</td></tr>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="vi">
<head><meta charset="utf-8"><title>TAKI Virtual Phone — Báo cáo chẩn đoán môi trường</title>
<style>
  body { font-family: -apple-system, sans-serif; margin: 24px; color: #0f172a; }
  table { width: 100%; border-collapse: collapse; margin-top: 16px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; font-size: 13px; }
  th { background: #f1f5f9; }
  .pass { color: #15803d; font-weight: 700; }
  .warn { color: #b45309; font-weight: 700; }
  .fail { color: #b91c1c; font-weight: 700; }
</style></head>
<body>
  <h1>TAKI Virtual Phone — Deep Environment Inspector</h1>
  <p>Thời điểm: <strong>${report.generatedAt}</strong> | Tổng: ${report.summary.total} mục — Đạt: ${report.summary.pass}, Cảnh báo: ${report.summary.warn}, Lỗi: ${report.summary.fail}</p>
  <table><thead><tr><th>Mã</th><th>Nhóm</th><th>Hạng mục</th><th>Trạng thái</th><th>Chi tiết</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>`;
}

export function renderDiagnosticsCsv(report: DeepDiagnosticReport): string {
  const header = "id,category,name,status,detail";
  const lines = report.probes.map((p) =>
    [p.id, p.category, p.name, p.status, p.detail]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(","),
  );
  return [header, ...lines].join("\n");
}
