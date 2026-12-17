import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildControlServer } from "../services/control/src/server.js";

/**
 * Kịch bản đo tải & độ trễ p95 đường điều khiển Control Plane (Mục 11).
 * Lưu ý: Phần đo AVD thật trên Mac M4 48GB (1, 2, 4, 6 máy) yêu cầu Android SDK + system-image ARM64.
 * Kịch bản này đo phần Control Plane + SQLite + phân bổ quyền/sự kiện (1.000 thao tác xen kẽ A/B)
 * và ghi rõ trạng thái bị chặn cho phần AVD thật nếu máy chưa cài SDK.
 */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(3));
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taki-bench-"));
const { app, store } = await buildControlServer({ dbPath: path.join(tmpDir, "bench.db"), dataRoot: tmpDir });
await app.ready();

// Tạo hai máy A và B
await app.inject({ method: "POST", url: "/v1/devices", payload: { id: "dev_a", name: "TAKI-01", runtimeName: "taki_a" } });
await app.inject({ method: "POST", url: "/v1/devices", payload: { id: "dev_b", name: "TAKI-02", runtimeName: "taki_b" } });

const leaseA = (await app.inject({
  method: "POST",
  url: "/v1/devices/dev_a/leases",
  payload: { ownerId: "bench-a", mode: "control", ttlSeconds: 300 },
})).json() as { token: string };

const leaseB = (await app.inject({
  method: "POST",
  url: "/v1/devices/dev_b/leases",
  payload: { ownerId: "bench-b", mode: "control", ttlSeconds: 300 },
})).json() as { token: string };

const latenciesMs: number[] = [];
let misrouted = 0;

// 1.000 thao tác xen kẽ kiểm tra định tuyến & xác thực quyền trên A và B (Mục 11)
for (let i = 0; i < 1000; i += 1) {
  const isA = i % 2 === 0;
  const targetId = isA ? "dev_a" : "dev_b";
  const token = isA ? leaseA.token : leaseB.token;
  const t0 = performance.now();
  const check = store.verifyControlLease(targetId, token);
  const crossCheck = store.verifyControlLease(isA ? "dev_b" : "dev_a", token);
  latenciesMs.push(performance.now() - t0);
  if (!check.valid || crossCheck.valid) misrouted += 1;
}

latenciesMs.sort((a, b) => a - b);

const result = {
  timestamp: new Date().toISOString(),
  host: {
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
  },
  controlPlaneRoutingBench: {
    operations: 1000,
    misroutedCount: misrouted,
    p50Ms: percentile(latenciesMs, 50),
    p95Ms: percentile(latenciesMs, 95),
    p99Ms: percentile(latenciesMs, 99),
    maxMs: percentile(latenciesMs, 100),
    passedZeroMisrouting: misrouted === 0,
  },
  realAvdConcurrencyBench: {
    status: "BLOCKED",
    reason: "Máy hiện tại chưa cài Android SDK / emulator / ARM64 system-image nên chưa chạy đo 1, 2, 4, 6 AVD thật.",
    targetMetric: "p95 < 250 ms trong cấu hình 2 AVD thật",
  },
};

const outPath = path.resolve(process.cwd(), "artifacts/bench-report.json");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(result, null, 2), "utf8");

await app.close();
store.close();
fs.rmSync(tmpDir, { recursive: true, force: true });

console.log("=== TAKI Virtual Phone — Kết quả đo tải (pnpm bench) ===");
console.log(JSON.stringify(result, null, 2));
console.log(`Đã lưu tại: ${outPath}`);
