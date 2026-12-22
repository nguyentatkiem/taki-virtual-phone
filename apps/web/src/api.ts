const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) || "http://127.0.0.1:4010/v1";

export interface ApiClientError {
  code: string;
  message: string;
  requestId?: string;
  retryable?: boolean;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "x-taki-role": localStorage.getItem("taki_role") || "admin",
      "x-taki-actor": localStorage.getItem("taki_actor") || "operator-mac",
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    let err: ApiClientError = { code: "HTTP_ERROR", message: `Lỗi HTTP ${res.status}` };
    try {
      err = (await res.json()) as ApiClientError;
    } catch {
      // keep default
    }
    throw err;
  }

  const ct = res.headers.get("content-type") || "";
  if (ct.includes("text/csv")) {
    return (await res.text()) as unknown as T;
  }
  return (await res.json()) as T;
}

export const api = {
  baseUrl: API_BASE,
  getHealth: () => request<{ status: string; latestSeq: number }>("/health"),
  getEnvironment: (sdkPath?: string) =>
    request<any>(`/environment${sdkPath ? `?sdkPath=${encodeURIComponent(sdkPath)}` : ""}`),
  listDevices: (q?: string, state?: string) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (state) params.set("state", state);
    const qs = params.toString();
    return request<{ items: any[]; total: number }>(`/devices${qs ? `?${qs}` : ""}`);
  },
  createDevice: (body: any) =>
    request<any>("/devices", { method: "POST", body: JSON.stringify(body) }),
  deviceAction: (id: string, action: "start" | "stop" | "restart", revision: number) =>
    request<any>(`/devices/${id}/actions`, {
      method: "POST",
      headers: { "Idempotency-Key": `${action}-${id}-${revision}-${Date.now()}` },
      body: JSON.stringify({ action, revision }),
    }),
  deleteDevice: (id: string, revision: number, confirmName: string) =>
    request<any>(
      `/devices/${id}?revision=${revision}&confirmName=${encodeURIComponent(confirmName)}`,
      { method: "DELETE" },
    ),
  acquireLease: (id: string, ownerId: string, mode: "view" | "control") =>
    request<any>(`/devices/${id}/leases`, {
      method: "POST",
      body: JSON.stringify({ ownerId, mode, ttlSeconds: 180 }),
    }),
  releaseLease: (leaseId: string) =>
    request<any>(`/leases/${leaseId}`, { method: "DELETE" }),
  sendInput: (id: string, body: any) =>
    request<any>(`/devices/${id}/input`, { method: "POST", body: JSON.stringify(body) }),
  listNetworkProfiles: () => request<{ items: any[] }>("/network-profiles"),
  createNetworkProfile: (body: any) =>
    request<any>("/network-profiles", { method: "POST", body: JSON.stringify(body) }),
  bindNetwork: (id: string, body: any) =>
    request<any>(`/devices/${id}/network`, { method: "PUT", body: JSON.stringify(body) }),
  probeNetwork: (id: string) =>
    request<any>(`/devices/${id}/probe`, { method: "POST", body: JSON.stringify({}) }),
  listNetworkProbes: (deviceId?: string) =>
    request<{ items: any[] }>(`/network-probes${deviceId ? `?deviceId=${deviceId}` : ""}`),
  listSnapshots: () => request<{ items: any[] }>("/snapshots"),
  createSnapshot: (deviceId: string, name: string) =>
    request<any>(`/devices/${deviceId}/snapshots`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  restoreSnapshot: (snapshotId: string, targetDeviceId: string) =>
    request<any>(`/snapshots/${snapshotId}/restore`, {
      method: "POST",
      body: JSON.stringify({ targetDeviceId, createBackupFirst: true, confirmOverwrite: true }),
    }),
  deleteSnapshot: (snapshotId: string) =>
    request<any>(`/snapshots/${snapshotId}`, { method: "DELETE" }),
  listJobs: () => request<{ items: any[] }>("/jobs"),
  createRun: (name: string, plan: any) =>
    request<any>("/runs", { method: "POST", body: JSON.stringify({ name, plan }) }),
  cancelJob: (jobId: string) =>
    request<any>(`/jobs/${jobId}/cancel`, { method: "POST", body: JSON.stringify({}) }),
  buildAiPlan: (prompt: string) =>
    request<any>("/ai/plan", { method: "POST", body: JSON.stringify({ prompt }) }),
  listAudit: (format: "json" | "csv" = "json", target?: string) => {
    const params = new URLSearchParams({ format });
    if (target) params.set("target", target);
    return request<any>(`/audit?${params.toString()}`);
  },
  listWorkers: () => request<{ items: any[] }>("/workers"),
  drainWorker: (id: string, draining: boolean) =>
    request<any>(`/workers/${id}/drain`, {
      method: "POST",
      body: JSON.stringify({ draining }),
    }),
  reconcile: () => request<any>("/reconcile", { method: "POST", body: JSON.stringify({}) }),
  appAction: (
    deviceId: string,
    body: { action: "install" | "launch" | "uninstall"; apkPath?: string; packageName?: string; confirmDataLoss?: boolean },
  ) => request<any>(`/devices/${deviceId}/apps`, { method: "POST", body: JSON.stringify(body) }),
  transferFile: (
    deviceId: string,
    body: { direction: "push" | "pull"; localPath: string; remotePath: string },
  ) => request<any>(`/devices/${deviceId}/files`, { method: "POST", body: JSON.stringify(body) }),
  syncClipboard: (deviceId: string, text: string) =>
    request<any>(`/devices/${deviceId}/clipboard`, { method: "POST", body: JSON.stringify({ text }) }),
  applyEnv: (
    deviceId: string,
    body: {
      gps?: { lat: number; lon: number };
      networkSpeed?: "full" | "lte" | "umts" | "edge" | "gsm";
      batteryLevel?: number;
      batteryCharging?: boolean;
      orientation?: "portrait" | "landscape";
    },
  ) => request<any>(`/devices/${deviceId}/env`, { method: "POST", body: JSON.stringify(body) }),
  batchInstallApk: (deviceIds: string[], fileName: string, dataBase64: string) =>
    request<{ requestId: string; results: Array<{ deviceId: string; name: string; ok: boolean; message: string }> }>(
      "/devices/batch-apk",
      {
        method: "POST",
        body: JSON.stringify({ deviceIds, fileName, dataBase64 }),
      },
    ),
  discoverUsbDevices: () =>
    request<{ requestId: string; count: number; devices: Array<{ deviceId: string; name: string; serial: string }> }>(
      "/devices/discover-usb",
      { method: "POST", body: JSON.stringify({}) },
    ),
  openScrcpy: (deviceId: string) =>
    request<any>(`/devices/${deviceId}/display/scrcpy`, { method: "POST", body: JSON.stringify({}) }),
  simulateTelephony: (
    deviceId: string,
    body: { kind: "call" | "cancel_call" | "sms"; phoneNumber: string; message?: string },
  ) => request<any>(`/devices/${deviceId}/telephony`, { method: "POST", body: JSON.stringify(body) }),
  connectWifiDevice: (address: string, name?: string) =>
    request<{ device: any; requestId: string }>("/devices/connect-wifi", {
      method: "POST",
      body: JSON.stringify({ address, name }),
    }),
  applySensors: (
    deviceId: string,
    body: { lightLux?: number; proximityCm?: number; shake?: boolean; fingerprintId?: number },
  ) => request<any>(`/devices/${deviceId}/sensors`, { method: "POST", body: JSON.stringify(body) }),
  recordScreenMp4: async (deviceId: string, durationSec = 5): Promise<Blob> => {
    const res = await fetch(`${API_BASE}/devices/${deviceId}/record`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-taki-role": localStorage.getItem("taki_role") || "admin",
        "x-taki-actor": localStorage.getItem("taki_actor") || "operator-mac",
      },
      body: JSON.stringify({ durationSec }),
    });
    if (!res.ok) throw new Error(`Ghi hình thất bại (${res.status})`);
    return res.blob();
  },
  batchPushMedia: (deviceIds: string[], fileName: string, dataBase64: string) =>
    request<{ requestId: string; results: Array<{ deviceId: string; name: string; ok: boolean; message: string }> }>(
      "/devices/batch-media",
      {
        method: "POST",
        body: JSON.stringify({ deviceIds, fileName, dataBase64 }),
      },
    ),
  cloneDevice: (deviceId: string, body: { count: number; prefix?: string; includeData: boolean }) =>
    request<{ clones: any[]; count: number; estimatedGb: number; freeDiskGb: number | null }>(
      `/devices/${deviceId}/clone`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  optimizeDevice: (deviceId: string, body: { animationScale?: number; width?: number; height?: number; dpi?: number }) =>
    request<{ ok: boolean; applied: string[] }>(`/devices/${deviceId}/optimize`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getLogcat: (deviceId: string, filter?: string, lines = 120) => {
    const qs = new URLSearchParams({ lines: String(lines) });
    if (filter) qs.set("filter", filter);
    return request<{ serial: string; count: number; lines: string[] }>(`/devices/${deviceId}/logcat?${qs.toString()}`);
  },
  inspectApk: (apkPath: string) =>
    request<{ fileName: string; sizeMb: number; sha256: string; validExtension: boolean }>("/apps/inspect", {
      method: "POST",
      body: JSON.stringify({ apkPath }),
    }),
  listDeviceProfiles: (category?: string) =>
    request<{ total: number; items: any[] }>(
      `/device-profiles${category ? `?category=${encodeURIComponent(category)}` : ""}`,
    ),
  batchCreateDevices: (body: {
    prefix: string;
    count: number;
    provider: string;
    profileId?: string;
    randomProfiles?: boolean;
    category?: string;
    systemImage?: string;
    networkProfileId?: string;
  }) => request<{ count: number; items: any[] }>("/devices/batch-create", { method: "POST", body: JSON.stringify(body) }),
  getDeepDiagnostics: () => request<any>("/environment/diagnostics?format=json"),
  installSdkPlan: (acceptGoogleLicense: boolean, includePlayStore = false) =>
    request<any>("/environment/install-sdk", {
      method: "POST",
      body: JSON.stringify({ acceptGoogleLicense, includePlayStore }),
    }),
  getSettings: () => request<{ avdStorageDir: string }>("/settings"),
  saveSettings: (avdStorageDir: string) =>
    request<any>("/settings", { method: "PUT", body: JSON.stringify({ avdStorageDir }) }),
  trimBloat: (deviceId: string) =>
    request<{ ok: boolean; disabledCount: number; disabled: string[] }>(`/devices/${deviceId}/trim-bloat`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  checkUpdate: () => request<any>("/system/update-check"),
  getLicense: () => request<any>("/system/license"),
  activateLicense: (licenseKey: string) =>
    request<any>("/system/license", { method: "POST", body: JSON.stringify({ licenseKey }) }),
  deviceCommand: (deviceId: string, command: string, arg?: string) =>
    request<{ ok: boolean; detail: string }>(`/devices/${deviceId}/command`, {
      method: "POST",
      body: JSON.stringify({ command, arg }),
    }),
  batchCommand: (deviceIds: string[], command: string, arg?: string) =>
    request<{ requestId: string; results: Array<{ deviceId: string; name: string; ok: boolean; message: string }> }>(
      "/devices/batch-command",
      { method: "POST", body: JSON.stringify({ deviceIds, command, arg }) },
    ),
  listPackages: (deviceId: string) =>
    request<{ serial: string; count: number; packages: string[] }>(`/devices/${deviceId}/packages`),
  listDeviceFiles: (deviceId: string, dir = "/sdcard/Download") =>
    request<{ serial: string; dir: string; entries: Array<{ name: string; size: string; isDir: boolean; fullPath: string }> }>(
      `/devices/${deviceId}/files/list?dir=${encodeURIComponent(dir)}`,
    ),
  deleteDeviceFile: (deviceId: string, remotePath: string) =>
    request<{ ok: boolean; deleted: string }>(
      `/devices/${deviceId}/files?remotePath=${encodeURIComponent(remotePath)}`,
      { method: "DELETE" },
    ),
  setCameraPoster: (deviceId: string, fileName: string, dataBase64: string, target: "wall" | "table" = "wall") =>
    request<{ ok: boolean; mode: string }>(`/devices/${deviceId}/camera-poster`, {
      method: "POST",
      body: JSON.stringify({ fileName, dataBase64, target }),
    }),
};
