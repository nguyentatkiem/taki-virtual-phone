import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SAMPLE_AUTOMATION_PLAN_B } from "../packages/contracts/src/index.js";
import { startTestProxy } from "../fixtures/test-proxy/src/index.js";
import { startTestProbeServer } from "../fixtures/test-server/src/index.js";
import { buildControlServer } from "../services/control/src/server.js";

/**
 * Kịch bản nghiệm thu xuyên suốt Mục 01 (bước 1–5 phần Control Plane + 2 Proxy thật + Khôi phục sau khởi động lại).
 * Xuất báo cáo máy đọc được vào `artifacts/acceptance-m1-report.json`.
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taki-m1-"));
const dbPath = path.join(tmpDir, "m1.db");

const probeServer = await startTestProbeServer(0);
const proxyA = await startTestProxy("qa_a", 0);
const proxyB = await startTestProxy("qa_b", 0);

const steps: Array<{ step: string; passed: boolean; details: Record<string, unknown> }> = [];

try {
  let ctx = await buildControlServer({ dbPath, dataRoot: tmpDir, testServerUrl: probeServer.url });
  await ctx.app.ready();

  // Bước 1: Tạo 2 hồ sơ proxy qa_a/qa_b và 2 máy TAKI-01 (dev_a) / TAKI-02 (dev_b)
  await ctx.app.inject({
    method: "POST",
    url: "/v1/network-profiles",
    payload: { id: "qa_a", name: "Proxy QA-A", protocol: "http", host: "127.0.0.1", port: proxyA.port },
  });
  await ctx.app.inject({
    method: "POST",
    url: "/v1/network-profiles",
    payload: { id: "qa_b", name: "Proxy QA-B", protocol: "http", host: "127.0.0.1", port: proxyB.port },
  });
  await ctx.app.inject({
    method: "POST",
    url: "/v1/devices",
    payload: { id: "dev_a", name: "TAKI-01", runtimeName: "taki_a", networkProfileId: "qa_a" },
  });
  await ctx.app.inject({
    method: "POST",
    url: "/v1/devices",
    payload: { id: "dev_b", name: "TAKI-02", runtimeName: "taki_b", networkProfileId: "qa_b" },
  });

  steps.push({
    step: "1. Tạo hai máy TAKI-01 và TAKI-02 kèm hai proxy độc lập qa_a/qa_b",
    passed: ctx.store.listDevices().total === 2,
    details: { proxyAPort: proxyA.port, proxyBPort: proxyB.port },
  });

  // Bước 3: Gửi hai yêu cầu có mã đối chiếu khác nhau & kiểm tra hai chiều
  const pA = (
    await ctx.app.inject({ method: "POST", url: "/v1/devices/dev_a/probe", payload: { correlationId: "m1-corr-A" } })
  ).json();
  const pB = (
    await ctx.app.inject({ method: "POST", url: "/v1/devices/dev_b/probe", payload: { correlationId: "m1-corr-B" } })
  ).json();
  const twoWayOk =
    pA.ok === true &&
    pB.ok === true &&
    proxyA.logs.some((l) => l.correlationId === "m1-corr-A") &&
    !proxyA.logs.some((l) => l.correlationId === "m1-corr-B") &&
    proxyB.logs.some((l) => l.correlationId === "m1-corr-B") &&
    probeServer.hits.find((h) => h.correlationId === "m1-corr-A")?.proxyId === "qa_a" &&
    probeServer.hits.find((h) => h.correlationId === "m1-corr-B")?.proxyId === "qa_b";

  steps.push({
    step: "3. Đối chiếu lưu lượng hai chiều (proxy log + máy chủ thử nghiệm)",
    passed: twoWayOk,
    details: { ipA: pA.observedIp, ipB: pB.observedIp },
  });

  // Bước 4: Dừng proxy A -> A báo lỗi & chặn tác vụ mới, B vẫn gửi được
  await proxyA.close();
  const pAAfter = (
    await ctx.app.inject({ method: "POST", url: "/v1/devices/dev_a/probe", payload: { correlationId: "m1-corr-A-down" } })
  ).json();
  const blockedRunA = await ctx.app.inject({
    method: "POST",
    url: "/v1/runs",
    payload: { name: "Blocked on A", plan: { ...SAMPLE_AUTOMATION_PLAN_B, deviceId: "dev_a" } },
  });
  const pBAfter = (
    await ctx.app.inject({ method: "POST", url: "/v1/devices/dev_b/probe", payload: { correlationId: "m1-corr-B-ok" } })
  ).json();

  steps.push({
    step: "4. Dừng proxy A: A báo lỗi & chặn tác vụ mới, B vẫn hoạt động độc lập",
    passed: pAAfter.ok === false && blockedRunA.statusCode === 502 && pBAfter.ok === true,
    details: { aOk: pAAfter.ok, blockedRunStatus: blockedRunA.statusCode, bOk: pBAfter.ok },
  });

  // Bước 5: Đóng rồi mở lại trình quản lý (Control Plane) & đối soát không mất dữ liệu B, không có cổng mồ côi
  ctx.store.openRuntimeSession({
    deviceId: "dev_b",
    workerId: "worker-mac-local",
    generation: 1,
    serial: "emulator-5556",
    pid: 99999,
    consolePort: 5556,
    uiautomatorPort: 8202,
  });
  await ctx.app.close();
  ctx.store.close();

  ctx = await buildControlServer({ dbPath, dataRoot: tmpDir, testServerUrl: probeServer.url });
  await ctx.app.ready();
  const recon = (await ctx.app.inject({ method: "POST", url: "/v1/reconcile" })).json();
  const afterDevices = ctx.store.listDevices();

  steps.push({
    step: "5. Đóng và mở lại trình quản lý: đối soát tiến trình, thu hồi cổng mồ côi, bảo toàn dữ liệu B",
    passed: afterDevices.total === 2 && recon.cleanedSessions.length === 1 && ctx.store.getDevice("dev_b")?.name === "TAKI-02",
    details: { totalDevices: afterDevices.total, reconcile: recon },
  });

  await ctx.app.close();
  ctx.store.close();

  const report = {
    generatedAt: new Date().toISOString(),
    allPassed: steps.every((s) => s.passed),
    note: "Bước 2 (nhập 'Chào Kiếm' trên AVD thật & tăng bộ đếm B trên màn hình thật) yêu cầu cài Android SDK + system-image ARM64.",
    steps,
  };
  const outPath = path.resolve(process.cwd(), "artifacts/acceptance-m1-report.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  console.log("=== TAKI Virtual Phone — Nghiệm thu M1 (Control + 2 Proxy + Reconcile) ===");
  console.log(JSON.stringify(report, null, 2));
  if (!report.allPassed) process.exit(1);
} finally {
  await proxyA.close().catch(() => {});
  await proxyB.close().catch(() => {});
  await probeServer.close().catch(() => {});
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
