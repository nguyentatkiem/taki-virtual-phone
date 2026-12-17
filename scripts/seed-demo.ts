import path from "node:path";
import { ControlStore } from "../services/control/src/db/store.js";

const dataRoot = path.resolve(process.cwd(), "data");
const store = new ControlStore(path.join(dataRoot, "taki-control.db"));

if (store.listWorkers().length === 0) {
  store.upsertWorker({
    id: "worker-mac-local",
    hostname: "MacBook-Pro-M4.local",
    baseUrl: "http://127.0.0.1:4020",
    platform: "mac-avd",
    version: "1.0.0",
    maxDevices: 6,
    cpuCores: 18,
    ramTotalMb: 65536,
    ramAvailableMb: 42100,
    diskAvailableGb: 16.0,
    capabilities: ["node-sqlite", "http-proxy"],
  });
}

if (!store.getNetworkProfile("qa_a")) {
  store.createNetworkProfile(
    { id: "qa_a", name: "Proxy thử nghiệm QA-A", protocol: "http", host: "127.0.0.1", port: 18081 },
    null,
  );
}
if (!store.getNetworkProfile("qa_b")) {
  store.createNetworkProfile(
    { id: "qa_b", name: "Proxy thử nghiệm QA-B", protocol: "http", host: "127.0.0.1", port: 18082 },
    null,
  );
}

if (!store.getDevice("dev_a")) {
  store.createDevice(
    {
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
    path.join(dataRoot, "devices"),
  );
}
if (!store.getDevice("dev_b")) {
  store.createDevice(
    {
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
    path.join(dataRoot, "devices"),
  );
}

store.close();
console.log("[seed-demo] Đã nạp dữ liệu mẫu TAKI-01, TAKI-02, qa_a, qa_b và worker-mac-local.");
