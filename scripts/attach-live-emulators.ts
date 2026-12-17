import path from "node:path";
import { ControlStore } from "../services/control/src/db/store.js";

const dbPath = path.resolve(process.cwd(), "services/control/data/taki-control.db");
const store = new ControlStore(dbPath);

const live = [
  { id: "dev_a", name: "TAKI-01", runtimeName: "taki_a", serial: "emulator-5554", port: 5554, ui: 8201 },
  { id: "dev_b", name: "TAKI-02", runtimeName: "taki_b", serial: "emulator-5556", port: 5556, ui: 8202 },
  { id: "dev_c", name: "TAKI-03", runtimeName: "taki_c", serial: "emulator-5558", port: 5558, ui: 8203 },
  { id: "dev_d", name: "TAKI-04", runtimeName: "taki_d", serial: "emulator-5560", port: 5560, ui: 8204 },
];

for (const d of live) {
  if (!store.getDevice(d.id)) {
    store.createDevice(
      {
        id: d.id,
        name: d.name,
        provider: "mac-avd",
        runtimeName: d.runtimeName,
        spec: {
          systemImage: "system-images;android-34;google_apis;arm64-v8a",
          abi: "arm64-v8a",
          width: 720,
          height: 1280,
          dpi: 320,
          ramMb: 2048,
          cpuCores: 2,
          diskGb: 1,
        },
      },
      path.resolve(process.cwd(), "services/control/data/devices"),
    );
  }
  const updated = store.updateDeviceState(d.id, { state: "READY", incrementGeneration: true });
  store.openRuntimeSession({
    deviceId: d.id,
    workerId: "worker-mac-local",
    generation: updated.generation,
    serial: d.serial,
    pid: null,
    consolePort: d.port,
    uiautomatorPort: d.ui,
  });
}

store.close();
console.log("[attach-live-emulators] Đã đồng bộ 4 máy thật (emulator-5554..5560) vào Control Plane!");
