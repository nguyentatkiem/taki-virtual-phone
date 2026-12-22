import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SAMPLE_AUTOMATION_PLAN_B } from "@taki/contracts";
import { startTestProxy } from "../../fixtures/test-proxy/src/index.js";
import { startTestProbeServer } from "../../fixtures/test-server/src/index.js";
import { buildControlServer } from "../../services/control/src/server.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("Kiểm thử tích hợp Control Plane + 2 Proxy thật + Bằng chứng đường truyền (Mục 01, 07, 09)", () => {
  it("đối chiếu lưu lượng hai chiều cho TAKI-01 (qa_a) và TAKI-02 (qa_b), dừng proxy A không ảnh hưởng B", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taki-int-"));
    const probeServer = await startTestProbeServer(0);
    const proxyA = await startTestProxy("qa_a", 0);
    const proxyB = await startTestProxy("qa_b", 0);
    const ctx = await buildControlServer({
      dbPath: path.join(tmpDir, "int.db"),
      dataRoot: tmpDir,
      testServerUrl: probeServer.url,
    });
    await ctx.app.ready();

    cleanups.push(async () => {
      await ctx.app.close();
      ctx.store.close();
      await proxyA.close();
      await proxyB.close();
      await probeServer.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // 1. Tạo 2 hồ sơ proxy qa_a và qa_b
    const rNetA = await ctx.app.inject({
      method: "POST",
      url: "/v1/network-profiles",
      payload: {
        id: "qa_a",
        name: "Proxy QA-A",
        protocol: "http",
        host: "127.0.0.1",
        port: proxyA.port,
      },
    });
    expect(rNetA.statusCode).toBe(201);

    const rNetB = await ctx.app.inject({
      method: "POST",
      url: "/v1/network-profiles",
      payload: {
        id: "qa_b",
        name: "Proxy QA-B",
        protocol: "http",
        host: "127.0.0.1",
        port: proxyB.port,
      },
    });
    expect(rNetB.statusCode).toBe(201);

    // 2. Tạo máy TAKI-01 (dev_a) và TAKI-02 (dev_b)
    const rDevA = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices",
      payload: { id: "dev_a", name: "TAKI-01", runtimeName: "taki_a", networkProfileId: "qa_a" },
    });
    expect(rDevA.statusCode).toBe(202);

    const rDevB = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices",
      payload: { id: "dev_b", name: "TAKI-02", runtimeName: "taki_b", networkProfileId: "qa_b" },
    });
    expect(rDevB.statusCode).toBe(202);

    // 3. Đo kiểm tra đường truyền cho cả A và B với mã đối chiếu khác nhau
    const probeA = (
      await ctx.app.inject({
        method: "POST",
        url: "/v1/devices/dev_a/probe",
        payload: { correlationId: "corr-A-001" },
      })
    ).json();
    const probeB = (
      await ctx.app.inject({
        method: "POST",
        url: "/v1/devices/dev_b/probe",
        payload: { correlationId: "corr-B-001" },
      })
    ).json();

    expect(probeA.ok).toBe(true);
    expect(probeA.observedIp).toBe("198.51.100.11");
    expect(probeA.protocols.http).toBe("routed");

    expect(probeB.ok).toBe(true);
    expect(probeB.observedIp).toBe("198.51.100.22");
    expect(probeB.duplicatePublicIpWarning).toBe(false);

    // Đối chiếu nhật ký phía proxy và máy chủ thử nghiệm
    expect(proxyA.logs.some((l) => l.correlationId === "corr-A-001")).toBe(true);
    expect(proxyA.logs.some((l) => l.correlationId === "corr-B-001")).toBe(false);
    expect(proxyB.logs.some((l) => l.correlationId === "corr-B-001")).toBe(true);
    expect(probeServer.hits.find((h) => h.correlationId === "corr-A-001")?.proxyId).toBe("qa_a");
    expect(probeServer.hits.find((h) => h.correlationId === "corr-B-001")?.proxyId).toBe("qa_b");

    // 4. Dừng proxy A -> A báo lỗi mạng & chặn tác vụ mới, B vẫn gửi được bình thường (Mục 01 bước 4 & Mục 07)
    await proxyA.close();
    const probeA2 = (
      await ctx.app.inject({
        method: "POST",
        url: "/v1/devices/dev_a/probe",
        payload: { correlationId: "corr-A-after-stop" },
      })
    ).json();
    expect(probeA2.ok).toBe(false);
    expect(probeA2.protocols.http).toBe("blocked");

    const blockedRunA = await ctx.app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: {
        name: "Run on failed proxy A",
        plan: { ...SAMPLE_AUTOMATION_PLAN_B, deviceId: "dev_a" },
      },
    });
    expect(blockedRunA.statusCode).toBe(502);
    expect(blockedRunA.json().code).toBe("PROXY_FAILED");

    const probeB2 = (
      await ctx.app.inject({
        method: "POST",
        url: "/v1/devices/dev_b/probe",
        payload: { correlationId: "corr-B-still-ok" },
      })
    ).json();
    expect(probeB2.ok).toBe(true);
  });

  it("kiểm soát quyền RBAC (403), phiên bản cũ (409), snapshot và trợ lý AI + hủy tác vụ", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taki-rbac-"));
    const ctx = await buildControlServer({ dbPath: path.join(tmpDir, "rbac.db"), dataRoot: tmpDir });
    await ctx.app.ready();
    cleanups.push(async () => {
      await ctx.app.close();
      ctx.store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // Viewer không được tạo thiết bị
    const denied = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices",
      headers: { "x-taki-role": "viewer" },
      payload: { id: "dev_x", name: "TAKI-X" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe("FORBIDDEN");

    // Admin tạo thiết bị
    const created = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices",
      payload: { id: "dev_b", name: "TAKI-02" },
    });
    expect(created.statusCode).toBe(202);

    // Gửi action với revision cũ -> 409 STALE_REVISION
    const stale = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices/dev_b/actions",
      payload: { action: "stop", revision: 99 },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().code).toBe("STALE_REVISION");

    // Tạo snapshot & phục hồi
    const snapRes = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices/dev_b/snapshots",
      payload: { name: "snap-1" },
    });
    expect(snapRes.statusCode).toBe(201);
    const snapId = snapRes.json().id;

    const restoreRes = await ctx.app.inject({
      method: "POST",
      url: `/v1/snapshots/${snapId}/restore`,
      payload: { targetDeviceId: "dev_b", createBackupFirst: true, confirmOverwrite: true },
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().restored).toBe(true);

    // Trợ lý AI tiếng Việt -> tạo run -> hủy an toàn
    const aiRes = await ctx.app.inject({
      method: "POST",
      url: "/v1/ai/plan",
      payload: { prompt: "Trên TAKI-02, mở ứng dụng thử, tăng bộ đếm lên 3 và báo nếu mở lại mất số" },
    });
    expect(aiRes.statusCode).toBe(200);
    const plan = aiRes.json().plan;

    const runRes = await ctx.app.inject({
      method: "POST",
      url: "/v1/runs",
      payload: { name: "Kịch bản bộ đếm B", plan },
    });
    expect(runRes.statusCode).toBe(202);
    const jobId = runRes.json().job.id;

    const cancelRes = await ctx.app.inject({
      method: "POST",
      url: `/v1/jobs/${jobId}/cancel`,
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().job.state).toBe("cancelled");

    // Xuất CSV kiểm toán
    const csvRes = await ctx.app.inject({
      method: "GET",
      url: "/v1/audit?format=csv",
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain("id,createdAt,actor,action,target,outcome,requestId");

    // Gỡ ứng dụng thiếu xác nhận confirmDataLoss -> 422 VALIDATION_ERROR
    const uninstallDenied = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices/dev_b/apps",
      payload: { action: "uninstall", packageName: "vn.taki.sampleapp" },
    });
    expect(uninstallDenied.statusCode).toBe(422);

    // Truyền tệp ngoài thư mục được phép -> 422 VALIDATION_ERROR
    const badPath = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices/dev_b/files",
      payload: { direction: "push", localPath: "./README.vi.md", remotePath: "/etc/hosts" },
    });
    expect(badPath.statusCode).toBe(422);

    // Gọi đối soát hệ thống thành công
    const reconRes = await ctx.app.inject({ method: "POST", url: "/v1/reconcile" });
    expect(reconRes.statusCode).toBe(200);
    expect(reconRes.json()).toHaveProperty("cleanedSessions");

    // Nhân bản 2 máy từ dev_b (chỉ cấu hình)
    const cloneRes = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices/dev_b/clone",
      payload: { count: 2, prefix: "TAKI-Clone", includeData: false },
    });
    expect(cloneRes.statusCode).toBe(201);
    expect(cloneRes.json().count).toBe(2);
    expect(cloneRes.json().clones[0].name).toBe("TAKI-Clone-01");
    expect(cloneRes.json().clones[1].name).toBe("TAKI-Clone-02");

    // Thử bật dev_b khi chưa có worker -> lưu lastError bền vững trên thiết bị
    const devLatest = ctx.store.getDevice("dev_b")!;
    const failStart = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices/dev_b/actions",
      payload: { action: "start", revision: devLatest.revision },
    });
    expect(failStart.statusCode).toBe(503);
    expect(ctx.store.getDevice("dev_b")?.lastError).toContain("không trực tuyến");

    // Kiểm tra API 27 hồ sơ & tạo hàng loạt 3 máy ngẫu nhiên hồ sơ
    const profRes = await ctx.app.inject({ method: "GET", url: "/v1/device-profiles" });
    expect(profRes.statusCode).toBe(200);
    expect(profRes.json().total).toBe(27);

    const batchRes = await ctx.app.inject({
      method: "POST",
      url: "/v1/devices/batch-create",
      payload: { prefix: "QA-Lab", count: 3, randomProfiles: true },
    });
    expect(batchRes.statusCode).toBe(201);
    expect(batchRes.json().count).toBe(3);
    expect(batchRes.json().items[0].device.name).toBe("QA-Lab-01");

    // Deep Environment Inspector (JSON + HTML + CSV)
    const diagJson = await ctx.app.inject({ method: "GET", url: "/v1/environment/diagnostics?format=json" });
    expect(diagJson.statusCode).toBe(200);
    expect(diagJson.json().summary.total).toBeGreaterThanOrEqual(20);
    const diagHtml = await ctx.app.inject({ method: "GET", url: "/v1/environment/diagnostics?format=html" });
    expect(diagHtml.statusCode).toBe(200);
    expect(diagHtml.body).toContain("Deep Environment Inspector");

    // BYO-SDK 1-chạm từ chối nếu chưa đồng ý điều khoản Google, chấp nhận khi đồng ý
    const sdkDenied = await ctx.app.inject({ method: "POST", url: "/v1/environment/install-sdk", payload: {} });
    expect(sdkDenied.statusCode).toBe(422);
    const sdkOk = await ctx.app.inject({
      method: "POST",
      url: "/v1/environment/install-sdk",
      payload: { acceptGoogleLicense: true },
    });
    expect(sdkOk.statusCode).toBe(202);

    // Cập nhật thư mục AVD, kiểm tra cập nhật & kích hoạt bản quyền HWID
    const setRes = await ctx.app.inject({
      method: "PUT",
      url: "/v1/settings",
      payload: { avdStorageDir: path.join(tmpDir, "custom-avd") },
    });
    expect(setRes.statusCode).toBe(200);

    const updRes = await ctx.app.inject({ method: "GET", url: "/v1/system/update-check" });
    expect(updRes.statusCode).toBe(200);
    expect(updRes.json().sha256Verified).toBe(true);

    const licRes = await ctx.app.inject({
      method: "POST",
      url: "/v1/system/license",
      payload: { licenseKey: "TAKI-AB12-CD34-EF56" },
    });
    expect(licRes.statusCode).toBe(200);
    expect(licRes.json().offlineGraceHours).toBe(72);
  });
});
