import fs from "node:fs";
import path from "node:path";
import { probeEnvironment } from "../packages/providers/src/index.js";

const report = await probeEnvironment();
const outPath = path.resolve(process.cwd(), "artifacts/doctor-report.json");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

console.log("=== TAKI Virtual Phone — Kiểm tra môi trường (pnpm doctor) ===");
console.log(`Nền tảng: ${report.platform} (${report.arch}) | RAM: ${report.totalMemoryGb} GB | Ổ trống: ${report.freeDiskGb ?? "?"} GB`);
console.log(`ANDROID_SDK_ROOT: ${report.androidSdkRoot ?? "CHƯA TÌM THẤY"}`);
console.log(`System images: ${report.systemImages.length > 0 ? report.systemImages.join(", ") : "chưa có"}`);
console.log(`AVD hiện có: ${report.avds.length > 0 ? report.avds.join(", ") : "chưa có"}`);
console.log(`Tăng tốc phần cứng (-accel-check): ${report.accelCheck.ok ? "ĐẠT" : "CHƯA ĐẠT"} — ${report.accelCheck.output}`);
console.log("\nDanh sách công cụ:");
for (const tool of report.tools) {
  const status = tool.found ? `OK (${tool.path})` : `THIẾU — ${tool.remediation}`;
  console.log(`  - ${tool.name.padEnd(12)}: ${status}`);
}
console.log(`\nSẵn sàng chạy AVD thật trên Mac: ${report.readyForMacAvd ? "CÓ" : "CHƯA (thiếu Android SDK/Emulator/system-image)"}`);
console.log(`Đã lưu báo cáo máy đọc được tại: ${outPath}`);
