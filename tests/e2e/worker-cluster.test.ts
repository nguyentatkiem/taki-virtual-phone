import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildControlServer } from "../../services/control/src/server.js";
import { buildWorkerServer } from "../../services/worker/src/server.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("Kiểm thử E2E cụm nhiều Worker & sự kiện seq đơn điệu (Mục 09, 11, 12 M5)", () => {
  it("đăng ký hai worker (Mac & Linux), kiểm tra xác thực token nội bộ, drain và sự kiện seq", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taki-e2e-"));
    const control = await buildControlServer({ dbPath: path.join(tmpDir, "e2e.db"), dataRoot: tmpDir });
    const controlAddr = await control.app.listen({ host: "127.0.0.1", port: 0 });

    const workerMac = await buildWorkerServer({
      workerId: "worker-mac-01",
      host: "127.0.0.1",
      port: 0,
      controlUrl: controlAddr,
      dataDir: tmpDir,
    });
    const workerAddr = await workerMac.app.listen({ host: "127.0.0.1", port: 0 });

    cleanups.push(async () => {
      await workerMac.app.close();
      await control.app.close();
      control.store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // Đăng ký worker Mac qua API thật
    const regMac = await fetch(`${controlAddr}/v1/workers/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "worker-mac-01",
        hostname: "mac-m4-lab",
        baseUrl: workerAddr,
        platform: "mac-avd",
        version: "1.0.0",
        maxDevices: 6,
        cpuCores: 12,
        ramTotalMb: 49152,
        ramAvailableMb: 32000,
        diskAvailableGb: 120,
        capabilities: ["adb", "emulator"],
      }),
    });
    expect(regMac.status).toBe(201);

    // Đăng ký worker Linux thứ hai
    const regLinux = await fetch(`${controlAddr}/v1/workers/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "worker-linux-01",
        hostname: "linux-kvm-01",
        baseUrl: "http://127.0.0.1:4099",
        platform: "linux-avd",
        version: "1.0.0",
        maxDevices: 12,
        cpuCores: 16,
        ramTotalMb: 65536,
        ramAvailableMb: 48000,
        diskAvailableGb: 400,
        capabilities: ["kvm", "adb"],
      }),
    });
    expect(regLinux.status).toBe(201);

    // Kiểm tra worker nội bộ từ chối khi thiếu x-worker-token
    const unauth = await fetch(`${workerAddr}/internal/runtime/stop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: "dev_a" }),
    });
    expect(unauth.status).toBe(403);

    // Drain worker Linux -> không còn nhận máy mới
    const drainRes = await fetch(`${controlAddr}/v1/workers/worker-linux-01/drain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draining: true }),
    });
    expect(drainRes.status).toBe(200);
    expect((await drainRes.json()).draining).toBe(true);

    // Kiểm tra sự kiện seq tăng đơn điệu
    const recent = (await (await fetch(`${controlAddr}/v1/events/recent?sinceSeq=0`)).json()) as {
      events: Array<{ seq: number }>;
      latestSeq: number;
    };
    expect(recent.events.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < recent.events.length; i += 1) {
      expect(recent.events[i].seq).toBeGreaterThan(recent.events[i - 1].seq);
    }
  });
});
