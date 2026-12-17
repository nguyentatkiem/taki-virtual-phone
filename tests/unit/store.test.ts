import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ControlStore } from "../../services/control/src/db/store.js";

const tmpDirs: string[] = [];

function makeTempDb(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "taki-store-"));
  tmpDirs.push(dir);
  return { dir, dbPath: path.join(dir, "control.db") };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Lưu bền vững SQLite & ràng buộc vòng đời (Mục 05)", () => {
  it("chạy migration từ cơ sở dữ liệu trống, sao lưu và phục hồi khớp số bản ghi", () => {
    const { dir, dbPath } = makeTempDb();
    const store = new ControlStore(dbPath);
    // Chạy migrate lần 2 phải idempotent
    expect(store.migrate()).toEqual([]);

    store.createDevice(
      { id: "dev_a", name: "TAKI-01", provider: "mac-avd", runtimeName: "taki_a", spec: {} as any },
      dir,
    );
    store.createDevice(
      { id: "dev_b", name: "TAKI-02", provider: "mac-avd", runtimeName: "taki_b", spec: {} as any },
      dir,
    );

    const backupPath = path.join(dir, "backup", "control-backup.db");
    store.backupTo(backupPath);
    store.close();

    const restored = new ControlStore(backupPath);
    expect(restored.listDevices().total).toBe(2);
    expect(restored.getDevice("dev_a")?.name).toBe("TAKI-01");
    expect(restored.getDevice("dev_b")?.name).toBe("TAKI-02");
    restored.close();
  });

  it("cấm hai phiên đang sống giữ cùng cổng trên một worker và cấp cổng độc lập", () => {
    const { dir, dbPath } = makeTempDb();
    const store = new ControlStore(dbPath);
    store.createDevice(
      { id: "dev_a", name: "TAKI-01", provider: "mac-avd", runtimeName: "taki_a", spec: {} as any },
      dir,
    );
    store.createDevice(
      { id: "dev_b", name: "TAKI-02", provider: "mac-avd", runtimeName: "taki_b", spec: {} as any },
      dir,
    );

    const pA = store.allocateFreePorts("worker-mac-local");
    expect(pA).toEqual({ consolePort: 5554, uiautomatorPort: 8201 });
    store.openRuntimeSession({
      deviceId: "dev_a",
      workerId: "worker-mac-local",
      generation: 1,
      serial: "emulator-5554",
      pid: 1001,
      consolePort: pA.consolePort,
      uiautomatorPort: pA.uiautomatorPort,
    });

    // Thử gán trùng cổng 5554 cho dev_b phải bị từ chối
    expect(() =>
      store.openRuntimeSession({
        deviceId: "dev_b",
        workerId: "worker-mac-local",
        generation: 1,
        serial: "emulator-5554",
        pid: 1002,
        consolePort: 5554,
        uiautomatorPort: 8202,
      }),
    ).toThrow(/Xung đột cổng/);

    // Cấp phát tự động cho dev_b phải nhận cổng kế tiếp 5556 & 8202
    const pB = store.allocateFreePorts("worker-mac-local");
    expect(pB).toEqual({ consolePort: 5556, uiautomatorPort: 8202 });
    store.close();
  });

  it("chỉ cho phép một quyền điều khiển (control) nhưng nhiều quyền xem (view) cùng lúc", () => {
    const { dir, dbPath } = makeTempDb();
    const store = new ControlStore(dbPath);
    store.createDevice(
      { id: "dev_a", name: "TAKI-01", provider: "mac-avd", runtimeName: "taki_a", spec: {} as any },
      dir,
    );

    const ctrl = store.acquireLease("dev_a", "user-1", "control", 120);
    expect(store.verifyControlLease("dev_a", ctrl.token!).valid).toBe(true);

    // user-2 không thể giành quyền control
    expect(() => store.acquireLease("dev_a", "user-2", "control", 120)).toThrow(/đang được giữ quyền điều khiển/);

    // nhưng user-2 và user-3 đều có thể mở quyền view
    const view2 = store.acquireLease("dev_a", "user-2", "view", 120);
    const view3 = store.acquireLease("dev_a", "user-3", "view", 120);
    expect(view2.mode).toBe("view");
    expect(view3.mode).toBe("view");
    store.close();
  });

  it("đối soát khi khởi động lại: giữ phiên còn sống, thu hồi cổng mồ côi của phiên đã chết (Mục 05 & 11)", () => {
    const { dir, dbPath } = makeTempDb();
    const store = new ControlStore(dbPath);
    store.createDevice(
      { id: "dev_a", name: "TAKI-01", provider: "mac-avd", runtimeName: "taki_a", spec: {} as any },
      dir,
    );
    store.createDevice(
      { id: "dev_b", name: "TAKI-02", provider: "mac-avd", runtimeName: "taki_b", spec: {} as any },
      dir,
    );

    store.updateDeviceState("dev_a", { state: "READY", incrementGeneration: true });
    store.openRuntimeSession({
      deviceId: "dev_a",
      workerId: "worker-mac-local",
      generation: 1,
      serial: "emulator-5554",
      pid: 2001,
      consolePort: 5554,
      uiautomatorPort: 8201,
    });
    store.updateDeviceState("dev_b", { state: "READY", incrementGeneration: true });
    store.openRuntimeSession({
      deviceId: "dev_b",
      workerId: "worker-mac-local",
      generation: 1,
      serial: "emulator-5556",
      pid: 2002,
      consolePort: 5556,
      uiautomatorPort: 8202,
    });

    // Giả lập chỉ có emulator-5556 (máy B) còn sống sau sự cố, máy A đã tắt đột ngột
    const recon = store.reconcileRuntimeSessions(new Set(["emulator-5556"]));
    expect(recon.keptSessions.length).toBe(1);
    expect(recon.cleanedSessions.length).toBe(1);
    expect(recon.markedUnknownDevices).toEqual(["dev_a"]);
    expect(store.getDevice("dev_a")?.state).toBe("UNKNOWN");
    expect(store.getDevice("dev_b")?.state).toBe("READY");

    // Cổng 5554/8201 của A đã được giải phóng và có thể cấp phát lại
    const freed = store.allocateFreePorts("worker-mac-local");
    expect(freed).toEqual({ consolePort: 5554, uiautomatorPort: 8201 });
    store.close();
  });
});
