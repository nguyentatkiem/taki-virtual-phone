import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Archive,
  BookOpen,
  Bot,
  CheckCircle2,
  FileBarChart2,
  FolderUp,
  Grid2X2,
  Home,
  ArrowLeft,
  Layers,
  Lock,
  Network,
  Play,
  PlusCircle,
  RefreshCw,
  Send,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  Square,
  Unlock,
  Workflow,
  XCircle,
  Zap,
} from "lucide-react";
import { api } from "./api";

type ScreenId =
  | "setup"
  | "overview"
  | "grid"
  | "multicontrol"
  | "create"
  | "control"
  | "network"
  | "apps"
  | "snapshots"
  | "scripts"
  | "ai"
  | "reports"
  | "workers"
  | "guide";

const NAV_GROUPS: Array<{
  heading: string;
  items: Array<{ id: ScreenId; label: string; icon: React.ReactNode }>;
}> = [
  {
    heading: "Vận hành chính",
    items: [
      { id: "overview", label: "02 Tổng quan", icon: <Activity size={18} /> },
      { id: "grid", label: "03 Lưới điện thoại", icon: <Grid2X2 size={18} /> },
      { id: "multicontrol", label: "Điều khiển nhiều máy", icon: <Layers size={18} /> },
      { id: "create", label: "04 Tạo máy mới", icon: <PlusCircle size={18} /> },
      { id: "control", label: "05 Điều khiển 1 máy", icon: <Smartphone size={18} /> },
    ],
  },
  {
    heading: "Mạng & Dữ liệu",
    items: [
      { id: "network", label: "06 Mạng & Proxy", icon: <Network size={18} /> },
      { id: "apps", label: "07 Ứng dụng & Tệp", icon: <FolderUp size={18} /> },
      { id: "snapshots", label: "08 Sao lưu", icon: <Archive size={18} /> },
    ],
  },
  {
    heading: "Tự động hóa & Hệ thống",
    items: [
      { id: "scripts", label: "09 Kịch bản", icon: <Workflow size={18} /> },
      { id: "ai", label: "10 Trợ lý AI", icon: <Bot size={18} /> },
      { id: "reports", label: "11 Báo cáo", icon: <FileBarChart2 size={18} /> },
      { id: "workers", label: "12 Máy chủ", icon: <Server size={18} /> },
      { id: "setup", label: "01 Thiết lập SDK", icon: <Settings size={18} /> },
      { id: "guide", label: "Hướng dẫn sử dụng", icon: <BookOpen size={18} /> },
    ],
  },
];

const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

const STATUS_LABELS: Record<string, string> = {
  READY: "Sẵn sàng",
  STOPPED: "Đã tắt",
  STARTING: "Đang bật",
  STOPPING: "Đang tắt",
  ERROR: "Đang lỗi",
  UNKNOWN: "Chưa rõ",
  HEALTHY: "Mạng tốt",
  DEGRADED: "Suy giảm",
  FAILED: "Lỗi proxy",
  online: "Trực tuyến",
  offline: "Ngoại tuyến",
  succeeded: "Hoàn tất",
  queued: "Chờ chạy",
  running: "Đang chạy",
  failed: "Thất bại",
  cancelled: "Đã hủy",
  ok: "Đạt",
};

function StatusBadge({ state }: { state: string }) {
  const label = STATUS_LABELS[state] || state;
  if (state === "READY" || state === "HEALTHY" || state === "online" || state === "succeeded" || state === "ok") {
    return (
      <span className="badge ok">
        <CheckCircle2 size={15} /> {label}
      </span>
    );
  }
  if (state === "STARTING" || state === "STOPPING" || state === "DEGRADED" || state === "queued" || state === "running") {
    return (
      <span className="badge warn">
        <AlertTriangle size={15} /> {label}
      </span>
    );
  }
  if (state === "ERROR" || state === "FAILED" || state === "offline" || state === "failed") {
    return (
      <span className="badge err">
        <XCircle size={15} /> {label}
      </span>
    );
  }
  return <span className="badge neutral">{label}</span>;
}

/**
 * Component hiển thị khung hình Android thật tốc độ cao:
 * - Ưu tiên luồng nhị phân WebSocket (/v1/devices/:id/ws-video) vẽ trực tiếp lên GPU <canvas> (createImageBitmap),
 *   kèm tự động dự phòng sang luồng multipart/x-mixed-replace nếu WebSocket ngắt.
 */
function LivePhoneFeed({
  deviceId,
  active,
  intervalMs = 450,
  refreshTrigger = 0,
  useStream = true,
}: {
  deviceId: string;
  active: boolean;
  intervalMs?: number;
  refreshTrigger?: number;
  useStream?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [wsAlive, setWsAlive] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);

  useEffect(() => {
    setFallbackFailed(false);
    if (!active || !useStream) {
      setWsAlive(false);
      return;
    }
    const fps = intervalMs <= 260 ? 6 : intervalMs <= 500 ? 4 : 2;
    const wsBase = api.baseUrl.replace(/^http/, "ws");
    let ws: WebSocket | null = null;
    let closed = false;

    try {
      ws = new WebSocket(`${wsBase}/devices/${deviceId}/ws-video?fps=${fps}`);
      ws.binaryType = "blob";
      ws.onopen = () => {
        if (!closed) setWsAlive(true);
      };
      ws.onclose = () => {
        if (!closed) setWsAlive(false);
      };
      ws.onerror = () => {
        if (!closed) setWsAlive(false);
      };
      ws.onmessage = async (ev) => {
        if (closed || document.visibilityState !== "visible") return;
        const canvas = canvasRef.current;
        if (!canvas || !(ev.data instanceof Blob)) return;
        try {
          const bmp = await createImageBitmap(ev.data);
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          const ctx = canvas.getContext("2d");
          ctx?.drawImage(bmp, 0, 0);
          bmp.close();
        } catch {
          // Bỏ qua khung hỏng
        }
      };
    } catch {
      setWsAlive(false);
    }

    return () => {
      closed = true;
      ws?.close();
    };
  }, [active, deviceId, intervalMs, refreshTrigger, useStream]);

  if (!active) return null;

  if (wsAlive) {
    return <canvas ref={canvasRef} className="live-screen-img" />;
  }

  if (fallbackFailed) return null;
  const fps = intervalMs <= 260 ? 5 : intervalMs <= 500 ? 3 : 2;
  return (
    <>
      <canvas ref={canvasRef} className="live-screen-img" style={{ display: "none" }} />
      <img
        className="live-screen-img"
        src={`${api.baseUrl}/devices/${deviceId}/stream?fps=${fps}`}
        alt={`Luồng trực tiếp ${deviceId}`}
        draggable={false}
        onError={() => setFallbackFailed(true)}
      />
    </>
  );
}

export function App() {
  const [screen, setScreen] = useState<ScreenId>("overview");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [envReport, setEnvReport] = useState<any>(null);
  const [sdkOverride, setSdkOverride] = useState("");
  const [devices, setDevices] = useState<any[]>([]);
  const [stateFilter, setStateFilter] = useState<string>("");
  const [searchText, setSearchText] = useState("");
  const [gridCols, setGridCols] = useState(2);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [activeLease, setActiveLease] = useState<any>(null);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [probes, setProbes] = useState<any[]>([]);
  const [snapshots, setSnapshots] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [workers, setWorkers] = useState<any[]>([]);

  // Form states
  const [newDevName, setNewDevName] = useState("TAKI-01");
  const [newDevId, setNewDevId] = useState("dev_a");
  const [newDevProvider, setNewDevProvider] = useState("mac-avd");
  const [newDevProfile, setNewDevProfile] = useState("");
  const [newDevRam, setNewDevRam] = useState(4096);

  const [netName, setNetName] = useState("Proxy thử nghiệm QA-A");
  const [netProtocol, setNetProtocol] = useState("http");
  const [netHost, setNetHost] = useState("127.0.0.1");
  const [netPort, setNetPort] = useState(18081);
  const [netUser, setNetUser] = useState("");
  const [netPass, setNetPass] = useState("");

  const [aiPrompt, setAiPrompt] = useState(
    "Trên TAKI-02, mở ứng dụng thử, tăng bộ đếm lên 3 và báo cho tôi nếu mở lại mà mất số",
  );
  const [aiProposal, setAiProposal] = useState<any>(null);
  const [snapName, setSnapName] = useState("clean-state-01");
  const [controlText, setControlText] = useState("Chào Kiếm");

  const [wsStatus, setWsStatus] = useState<"connected" | "resyncing" | "offline">("offline");
  const [lastSeq, setLastSeq] = useState<number>(0);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [batchResults, setBatchResults] = useState<Array<{ deviceId: string; ok: boolean; message: string }>>([]);
  const [apkPath, setApkPath] = useState("./fixtures/sample-app/app/build/outputs/apk/debug/app-debug.apk");
  const [pkgName, setPkgName] = useState("vn.taki.sampleapp");
  const [fileLocalPath, setFileLocalPath] = useState("./README.vi.md");
  const [fileRemotePath, setFileRemotePath] = useState("/sdcard/Download/README.vi.md");
  const [clipboardText, setClipboardText] = useState("Chào Kiếm");
  const [scriptName, setScriptName] = useState("Kiểm tra bộ đếm bền vững");
  const [scriptSteps, setScriptSteps] = useState<Array<{ op: string; target?: string; value?: string }>>([
    { op: "launchApp", target: "vn.taki.sampleapp" },
    { op: "assertText", target: "counter", value: "0" },
    { op: "tap", target: "increment" },
    { op: "assertText", target: "counter", value: "1" },
  ]);

  // Multi-Screen Sync Control Wall states
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([]);
  const [multiSyncEnabled, setMultiSyncEnabled] = useState<boolean>(true);
  const [multiCols, setMultiCols] = useState<number>(4);
  const [multiLeases, setMultiLeases] = useState<Record<string, { id: string; token: string }>>({});
  const [multiText, setMultiText] = useState<string>("Chào Kiếm");
  const [multiRipple, setMultiRipple] = useState<{ x: number; y: number; ts: number } | null>(null);
  const [multiResults, setMultiResults] = useState<Array<{ deviceId: string; name: string; ok: boolean; msg: string }>>([]);
  const [frameBump, setFrameBump] = useState<number>(0);
  const [streamIntervalMs, setStreamIntervalMs] = useState<number>(450);
  const [pointerStart, setPointerStart] = useState<{ x: number; y: number; px: number; py: number; ts: number } | null>(null);
  const [newDevImage, setNewDevImage] = useState<string>("system-images;android-34;google_apis;arm64-v8a");
  const [mediaUploading, setMediaUploading] = useState<boolean>(false);
  const [mediaBatchResults, setMediaBatchResults] = useState<Array<{ deviceId: string; name: string; ok: boolean; message: string }>>([]);
  const [cloneCount, setCloneCount] = useState<number>(2);
  const [cloneIncludeData, setCloneIncludeData] = useState<boolean>(false);
  const [logcatFilter, setLogcatFilter] = useState<string>("");
  const [logcatLines, setLogcatLines] = useState<string[]>([]);
  const [apkInspectInfo, setApkInspectInfo] = useState<{ fileName: string; sizeMb: number; sha256: string } | null>(null);
  const [deviceProfiles, setDeviceProfiles] = useState<any[]>([]);
  const [profileCatFilter, setProfileCatFilter] = useState<string>("");
  const [selectedProfileId, setSelectedProfileId] = useState<string>("compact_qa_720p");
  const [batchCreateCount, setBatchCreateCount] = useState<number>(1);
  const [batchRandomProfiles, setBatchRandomProfiles] = useState<boolean>(false);
  const [newDevVmHeap, setNewDevVmHeap] = useState<number>(384);
  const [newDevRefreshHz, setNewDevRefreshHz] = useState<number>(60);
  const [newDevVulkan, setNewDevVulkan] = useState<boolean>(false);
  const [newDevAudio, setNewDevAudio] = useState<boolean>(true);

  // Theme (Light / Graphite Dark), Language (VI / EN), Deep Inspector, AVD Storage, Update & License
  const [theme, setTheme] = useState<"light" | "dark">(
    () => (localStorage.getItem("taki_theme") === "dark" ? "dark" : "light"),
  );
  const [lang, setLang] = useState<"vi" | "en">(
    () => (localStorage.getItem("taki_lang") === "en" ? "en" : "vi"),
  );
  const [deepDiag, setDeepDiag] = useState<any>(null);
  const [avdStorageDir, setAvdStorageDir] = useState<string>("");
  const [acceptGoogleSdkLic, setAcceptGoogleSdkLic] = useState<boolean>(false);
  const [sdkInstallResult, setSdkInstallResult] = useState<any>(null);
  const [updateInfo, setUpdateInfo] = useState<any>(null);
  const [licenseInfo, setLicenseInfo] = useState<any>(null);
  const [licenseInput, setLicenseInput] = useState<string>("");

  // Thanh lệnh nhanh Cmd+K, Macro Recorder, Master-Follower, Live App Manager & File Explorer
  const [cmdBarOpen, setCmdBarOpen] = useState<boolean>(false);
  const [cmdText, setCmdText] = useState<string>("wake --all");
  const [masterFollowerMode, setMasterFollowerMode] = useState<boolean>(false);
  const [macroRecording, setMacroRecording] = useState<boolean>(false);
  const [macroSteps, setMacroSteps] = useState<Array<{ delayMs: number; payload: any }>>([]);
  const [macroLastTs, setMacroLastTs] = useState<number>(0);
  const [macroLoops, setMacroLoops] = useState<number>(1);
  const [macroPlaying, setMacroPlaying] = useState<boolean>(false);
  const [quickUrl, setQuickUrl] = useState<string>("https://taki.vn");
  const [installedPackages, setInstalledPackages] = useState<string[]>([]);
  const [explorerDir, setExplorerDir] = useState<string>("/sdcard/Download");
  const [explorerEntries, setExplorerEntries] = useState<Array<{ name: string; size: string; isDir: boolean; fullPath: string }>>([]);
  const [heroPrompt, setHeroPrompt] = useState<string>("");

  // Phím tắt Cmd+K / Ctrl+K mở Spotlight Modal và Esc để đóng
  useEffect(() => {
    const onShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdBarOpen((v) => !v);
      } else if (e.key === "Escape" && cmdBarOpen) {
        setCmdBarOpen(false);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [cmdBarOpen]);

  // Tự ẩn thông báo thành công sau 4.5 giây
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("taki_theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("taki_lang", lang);
  }, [lang]);

  // Mô phỏng môi trường QA chuẩn Android SDK + kéo thả APK hàng loạt
  const [qaGpsPreset, setQaGpsPreset] = useState<string>("21.0285,105.8542");
  const [qaNetSpeed, setQaNetSpeed] = useState<"full" | "lte" | "umts" | "edge" | "gsm">("full");
  const [qaBattery, setQaBattery] = useState<number>(85);
  const [qaCharging, setQaCharging] = useState<boolean>(true);
  const [qaOrientation, setQaOrientation] = useState<"portrait" | "landscape">("portrait");
  const [apkDragging, setApkDragging] = useState<boolean>(false);
  const [apkUploading, setApkUploading] = useState<boolean>(false);
  const [apkBatchResults, setApkBatchResults] = useState<Array<{ deviceId: string; name: string; ok: boolean; message: string }>>([]);
  const [qaPhoneNum, setQaPhoneNum] = useState<string>("0901234567");
  const [qaSmsText, setQaSmsText] = useState<string>("Ma OTP TAKI cua ban la 482910");
  const [wifiAddr, setWifiAddr] = useState<string>("192.168.1.50:5555");
  const [directKeyboardOn, setDirectKeyboardOn] = useState<boolean>(false);
  const [recordingMp4, setRecordingMp4] = useState<boolean>(false);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [env, devRes, profRes, probeRes, snapRes, jobRes, audRes, wkRes, dpRes, setRes, licRes] = await Promise.all([
        api.getEnvironment(sdkOverride || undefined),
        api.listDevices(searchText || undefined, stateFilter || undefined),
        api.listNetworkProfiles(),
        api.listNetworkProbes(),
        api.listSnapshots(),
        api.listJobs(),
        api.listAudit("json"),
        api.listWorkers(),
        api.listDeviceProfiles(),
        api.getSettings(),
        api.getLicense(),
      ]);
      setEnvReport(env);
      setDevices(devRes.items);
      setProfiles(profRes.items);
      setProbes(probeRes.items);
      setSnapshots(snapRes.items);
      setJobs(jobRes.items);
      setAuditLogs(audRes.items);
      setWorkers(wkRes.items);
      setDeviceProfiles(dpRes.items);
      if (!avdStorageDir && setRes.avdStorageDir) setAvdStorageDir(setRes.avdStorageDir);
      setLicenseInfo(licRes);
      if (!selectedDeviceId && devRes.items.length > 0) {
        setSelectedDeviceId(devRes.items[0].id);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Không kết nối được tới máy chủ điều phối TAKI (127.0.0.1:4010).");
    } finally {
      setLoading(false);
    }
  }, [sdkOverride, searchText, stateFilter, selectedDeviceId]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    const wsUrl = (import.meta.env.VITE_WS_URL as string | undefined) || "ws://127.0.0.1:4010/v1/events";
    let ws: WebSocket | null = null;
    let closed = false;
    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => setWsStatus("connected");
      ws.onclose = () => {
        if (!closed) setWsStatus("offline");
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { seq?: number; type?: string };
          if (typeof msg.seq === "number") {
            setLastSeq((prev) => {
              if (prev > 0 && msg.seq! > prev + 1) {
                setWsStatus("resyncing");
                void refreshAll().then(() => setWsStatus("connected"));
              }
              return Math.max(prev, msg.seq!);
            });
            if (msg.type && msg.type !== "connection.ready") {
              void refreshAll();
            }
          }
        } catch {
          // ignore malformed frame
        }
      };
    } catch {
      setWsStatus("offline");
    }
    return () => {
      closed = true;
      ws?.close();
    };
  }, [refreshAll]);

  const selectedDevice = useMemo(
    () => devices.find((d) => d.id === selectedDeviceId) || devices[0] || null,
    [devices, selectedDeviceId],
  );

  const readyCount = devices.filter((d) => d.state === "READY").length;
  const errorCount = devices.filter((d) => d.state === "ERROR" || d.state === "UNKNOWN").length;
  const proxyErrorCount = devices.filter((d) => d.networkHealth === "FAILED").length;

  // Bắt phím trực tiếp từ bàn phím Mac gửi thẳng tới máy Android đang giữ quyền (Màn hình 05)
  useEffect(() => {
    if (!directKeyboardOn || screen !== "control" || !selectedDevice || !activeLease?.token) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const keyMap: Record<string, string> = {
        Enter: "KEYCODE_ENTER",
        Backspace: "KEYCODE_DEL",
        Escape: "KEYCODE_BACK",
        ArrowUp: "KEYCODE_DPAD_UP",
        ArrowDown: "KEYCODE_DPAD_DOWN",
        ArrowLeft: "KEYCODE_DPAD_LEFT",
        ArrowRight: "KEYCODE_DPAD_RIGHT",
        Tab: "KEYCODE_TAB",
      };
      if (keyMap[e.key]) {
        e.preventDefault();
        void api
          .sendInput(selectedDevice.id, {
            leaseToken: activeLease.token,
            generation: selectedDevice.generation,
            kind: "key",
            keyCode: keyMap[e.key],
          })
          .then(() => setFrameBump((b) => b + 1));
      } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        void api
          .sendInput(selectedDevice.id, {
            leaseToken: activeLease.token,
            generation: selectedDevice.generation,
            kind: "text",
            text: e.key,
          })
          .then(() => setFrameBump((b) => b + 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [directKeyboardOn, screen, selectedDevice, activeLease]);

  async function runWithFeedback(fn: () => Promise<void>, successText: string) {
    setErrorMsg(null);
    setNotice(null);
    try {
      await fn();
      setNotice(successText);
      await refreshAll();
    } catch (err: any) {
      setErrorMsg(err?.message || "Thao tác thất bại.");
    }
  }

  function toggleBatchDevice(id: string) {
    setSelectedBatchIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function runBatchAction(kind: "start" | "stop" | "probe", targetIds?: string[]) {
    const ids = targetIds ?? selectedBatchIds;
    const targets = devices.filter((d) => ids.includes(d.id));
    if (targets.length === 0) return;
    const results: Array<{ deviceId: string; ok: boolean; message: string }> = [];
    for (const d of targets) {
      try {
        if (kind === "probe") {
          const res = await api.probeNetwork(d.id);
          results.push({
            deviceId: d.id,
            ok: Boolean(res.ok),
            message: res.ok ? `IP ${res.observedIp}` : res.error || "Lỗi proxy",
          });
        } else {
          await api.deviceAction(d.id, kind, d.revision);
          results.push({ deviceId: d.id, ok: true, message: `Đã gửi lệnh ${kind}` });
        }
      } catch (err: any) {
        results.push({ deviceId: d.id, ok: false, message: err?.message || "Lỗi" });
      }
    }
    setBatchResults(results);
    setNotice(`Đã thực hiện thao tác hàng loạt trên ${targets.length} máy.`);
    await refreshAll();
  }

  async function quickCreatePair() {
    await runWithFeedback(async () => {
      const existingProfIds = new Set(profiles.map((p) => p.id));
      if (!existingProfIds.has("qa_a")) {
        await api.createNetworkProfile({
          id: "qa_a",
          name: "Proxy thử nghiệm QA-A",
          protocol: "http",
          host: "127.0.0.1",
          port: 18081,
        });
      }
      if (!existingProfIds.has("qa_b")) {
        await api.createNetworkProfile({
          id: "qa_b",
          name: "Proxy thử nghiệm QA-B",
          protocol: "http",
          host: "127.0.0.1",
          port: 18082,
        });
      }
      const existingDevIds = new Set(devices.map((d) => d.id));
      if (!existingDevIds.has("dev_a")) {
        await api.createDevice({
          id: "dev_a",
          name: "TAKI-01",
          provider: "mac-avd",
          runtimeName: "taki_a",
          networkProfileId: "qa_a",
        });
      }
      if (!existingDevIds.has("dev_b")) {
        await api.createDevice({
          id: "dev_b",
          name: "TAKI-02",
          provider: "mac-avd",
          runtimeName: "taki_b",
          networkProfileId: "qa_b",
        });
      }
    }, "Đã khởi tạo nhanh bộ đôi TAKI-01 (qa_a) & TAKI-02 (qa_b).");
  }

  function getNavCount(id: ScreenId): number | null {
    if (id === "grid") return devices.length;
    if (id === "multicontrol") return multiSelectedIds.length || devices.length;
    if (id === "network") return profiles.length;
    if (id === "snapshots") return snapshots.length;
    if (id === "scripts") return jobs.length;
    if (id === "workers") return workers.length;
    return null;
  }

  // Tự động chọn tất cả thiết bị lần đầu khi vào tường điều khiển nhiều máy
  useEffect(() => {
    if (multiSelectedIds.length === 0 && devices.length > 0) {
      setMultiSelectedIds(devices.map((d) => d.id));
    }
  }, [devices, multiSelectedIds.length]);

  function toggleMultiDevice(id: string) {
    setMultiSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function acquireAllMultiLeases() {
    const targets = devices.filter((d) => multiSelectedIds.includes(d.id));
    if (targets.length === 0) return;
    setErrorMsg(null);
    const nextLeases: Record<string, { id: string; token: string }> = { ...multiLeases };
    const results: Array<{ deviceId: string; name: string; ok: boolean; msg: string }> = [];
    await Promise.all(
      targets.map(async (d) => {
        try {
          const lease = await api.acquireLease(d.id, "operator-multi", "control");
          nextLeases[d.id] = { id: lease.id, token: lease.token };
          results.push({ deviceId: d.id, name: d.name, ok: true, msg: "Đã giữ quyền" });
        } catch (err: any) {
          results.push({ deviceId: d.id, name: d.name, ok: false, msg: err?.message || "Không giữ được quyền" });
        }
      }),
    );
    setMultiLeases(nextLeases);
    setMultiResults(results);
    setNotice(`Đã xin quyền điều khiển đồng loạt cho ${targets.length} máy.`);
  }

  async function releaseAllMultiLeases() {
    const entries = Object.entries(multiLeases);
    await Promise.all(
      entries.map(async ([, lease]) => {
        try {
          await api.releaseLease(lease.id);
        } catch {
          // ignore
        }
      }),
    );
    setMultiLeases({});
    setMultiResults([]);
    setNotice("Đã trả quyền điều khiển của tất cả máy (chuyển về chỉ xem).");
  }

  async function broadcastMultiInput(
    payload: {
      kind: "tap" | "swipe" | "key" | "text" | "pinch_in" | "pinch_out";
      x?: number;
      y?: number;
      endX?: number;
      endY?: number;
      durationMs?: number;
      keyCode?: string;
      text?: string;
    },
    originDeviceId?: string,
  ) {
    const targetIds = multiSyncEnabled
      ? multiSelectedIds
      : originDeviceId
        ? [originDeviceId]
        : multiSelectedIds.slice(0, 1);
    const targets = devices.filter((d) => targetIds.includes(d.id));
    if (targets.length === 0) {
      setErrorMsg("Chưa chọn máy nào để gửi thao tác.");
      return;
    }

    if (payload.kind === "tap" && payload.x !== undefined && payload.y !== undefined) {
      setMultiRipple({ x: payload.x, y: payload.y, ts: Date.now() });
    }

    // Nếu đang bật Ghi Macro thì lưu lại bước kèm độ trễ thực
    if (macroRecording) {
      const now = Date.now();
      const delayMs = macroLastTs > 0 ? Math.min(5000, Math.max(150, now - macroLastTs)) : 0;
      setMacroSteps((prev) => [...prev, { delayMs, payload }]);
      setMacroLastTs(now);
    }

    const results: Array<{ deviceId: string; name: string; ok: boolean; msg: string }> = [];
    await Promise.all(
      targets.map(async (d) => {
        const lease = multiLeases[d.id];
        if (!lease?.token) {
          results.push({ deviceId: d.id, name: d.name, ok: false, msg: "Chưa giữ quyền điều khiển" });
          return;
        }
        try {
          await api.sendInput(d.id, {
            leaseToken: lease.token,
            generation: d.generation,
            ...payload,
          });
          results.push({ deviceId: d.id, name: d.name, ok: true, msg: `Đã gửi ${payload.kind}` });
        } catch (err: any) {
          results.push({ deviceId: d.id, name: d.name, ok: false, msg: err?.message || "Lỗi gửi lệnh" });
        }
      }),
    );
    setMultiResults(results);
    setFrameBump((b) => b + 1);
    const okCount = results.filter((r) => r.ok).length;
    setNotice(
      `Đã phát thao tác '${payload.kind}' tới ${targets.length} máy (${okCount} đạt, ${targets.length - okCount} lỗi/chưa bật worker).`,
    );
  }

  async function quickCreateFourPhones() {
    await runWithFeedback(async () => {
      const existing = new Set(devices.map((d) => d.id));
      const presets = [
        { id: "dev_a", name: "TAKI-01", runtimeName: "taki_a" },
        { id: "dev_b", name: "TAKI-02", runtimeName: "taki_b" },
        { id: "dev_c", name: "TAKI-03", runtimeName: "taki_c" },
        { id: "dev_d", name: "TAKI-04", runtimeName: "taki_d" },
      ];
      for (const p of presets) {
        if (!existing.has(p.id)) {
          await api.createDevice({ ...p, provider: "mac-avd" });
        }
      }
      setMultiSelectedIds(presets.map((p) => p.id));
    }, "Đã sẵn sàng 4 màn hình TAKI-01 → TAKI-04 trên tường điều khiển đồng bộ.");
  }

  async function applyQaEnvToDevices(targetIds: string[]) {
    if (targetIds.length === 0) {
      setErrorMsg("Chưa chọn máy nào để áp dụng môi trường mô phỏng.");
      return;
    }
    const [latStr, lonStr] = qaGpsPreset.split(",");
    const lat = Number(latStr);
    const lon = Number(lonStr);
    const results: Array<{ deviceId: string; name: string; ok: boolean; msg: string }> = [];
    await Promise.all(
      targetIds.map(async (id) => {
        const d = devices.find((x) => x.id === id);
        try {
          const res = await api.applyEnv(id, {
            gps: Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : undefined,
            networkSpeed: qaNetSpeed,
            batteryLevel: qaBattery,
            batteryCharging: qaCharging,
            orientation: qaOrientation,
          });
          results.push({ deviceId: id, name: d?.name || id, ok: true, msg: res.applied.join(", ") });
        } catch (err: any) {
          results.push({ deviceId: id, name: d?.name || id, ok: false, msg: err?.message || "Lỗi áp dụng" });
        }
      }),
    );
    setMultiResults(results);
    setFrameBump((b) => b + 1);
    const okCount = results.filter((r) => r.ok).length;
    setNotice(`Đã áp dụng môi trường QA (GPS/Mạng/Pin/Xoay) cho ${okCount}/${targetIds.length} máy.`);
  }

  async function handleBatchApkFile(file: File, targetIds: string[]) {
    if (!file.name.toLowerCase().endsWith(".apk")) {
      setErrorMsg("Vui lòng chọn hoặc kéo thả tệp có đuôi .apk.");
      return;
    }
    if (targetIds.length === 0) {
      setErrorMsg("Chưa chọn máy đích để cài APK.");
      return;
    }
    setApkUploading(true);
    setErrorMsg(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const dataBase64 = btoa(binary);
      const res = await api.batchInstallApk(targetIds, file.name, dataBase64);
      setApkBatchResults(res.results);
      const okCount = res.results.filter((r) => r.ok).length;
      setNotice(`Đã cài '${file.name}' lên ${okCount}/${res.results.length} máy.`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Lỗi cài APK hàng loạt.");
    } finally {
      setApkUploading(false);
    }
  }

  async function handleBatchMediaFile(file: File, targetIds: string[]) {
    if (targetIds.length === 0) {
      setErrorMsg("Chưa chọn máy đích để đẩy ảnh/video vào Thư viện.");
      return;
    }
    setMediaUploading(true);
    setErrorMsg(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const res = await api.batchPushMedia(targetIds, file.name, btoa(binary));
      setMediaBatchResults(res.results);
      const okCount = res.results.filter((r) => r.ok).length;
      setNotice(`Đã đẩy '${file.name}' vào Thư viện ảnh của ${okCount}/${res.results.length} máy.`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Lỗi đẩy ảnh/video vào Gallery.");
    } finally {
      setMediaUploading(false);
    }
  }

  async function replayMacro() {
    if (macroSteps.length === 0) {
      setErrorMsg("Chưa có bước nào trong Macro. Hãy bấm 'Ghi thao tác' rồi chạm/vuốt trên màn hình.");
      return;
    }
    setMacroPlaying(true);
    setErrorMsg(null);
    try {
      for (let loop = 1; loop <= macroLoops; loop += 1) {
        for (const step of macroSteps) {
          if (step.delayMs > 0) {
            await new Promise((r) => setTimeout(r, step.delayMs));
          }
          await broadcastMultiInput(step.payload);
        }
      }
      setNotice(`Đã phát lại xong Macro (${macroSteps.length} bước × ${macroLoops} vòng) trên ${multiSelectedIds.length} máy.`);
    } finally {
      setMacroPlaying(false);
    }
  }

  async function executeQuickCommandLine(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const isAll = /--all\b/i.test(trimmed);
    const cleaned = trimmed.replace(/--all\b/gi, "").trim();
    const targetIds = isAll
      ? (multiSelectedIds.length > 0 ? multiSelectedIds : devices.map((d) => d.id))
      : selectedDevice
        ? [selectedDevice.id]
        : devices.slice(0, 1).map((d) => d.id);

    if (targetIds.length === 0) {
      setErrorMsg("Không có thiết bị đích nào để thực thi lệnh.");
      return;
    }

    const parts = cleaned.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
    const cmd = (parts[0] || "").toLowerCase();
    const arg = parts.slice(1).join(" ").replace(/^"|"$/g, "");

    if (cmd === "swipe") {
      const dir = arg.toLowerCase();
      const map: Record<string, any> = {
        up: { kind: "swipe", x: 0.5, y: 0.78, endX: 0.5, endY: 0.22, durationMs: 250 },
        down: { kind: "swipe", x: 0.5, y: 0.25, endX: 0.5, endY: 0.78, durationMs: 250 },
        left: { kind: "swipe", x: 0.82, y: 0.5, endX: 0.18, endY: 0.5, durationMs: 250 },
        right: { kind: "swipe", x: 0.18, y: 0.5, endX: 0.82, endY: 0.5, durationMs: 250 },
      };
      await broadcastMultiInput(map[dir] || map.up);
      return;
    }
    if (cmd === "text") {
      await broadcastMultiInput({ kind: "text", text: arg });
      return;
    }

    const cmdMap: Record<string, string> = {
      url: "open_url",
      open: "open_app",
      clear: "clear_app",
      "stop-app": "force_stop",
      wake: "wake_unlock",
      "notify-open": "notify_open",
      "notify-close": "notify_close",
      settings: "open_settings",
      "stay-awake": arg === "off" ? "stay_awake_off" : "stay_awake_on",
      airplane: arg === "off" ? "airplane_off" : "airplane_on",
    };

    const mapped = cmdMap[cmd];
    if (!mapped) {
      setErrorMsg(`Lệnh '${cmd}' không hợp lệ. Hỗ trợ: url, open, clear, stop-app, swipe, text, wake, notify-open, notify-close, stay-awake, airplane, settings.`);
      return;
    }

    await runWithFeedback(async () => {
      const res = await api.batchCommand(targetIds, mapped, arg || undefined);
      setMultiResults(res.results.map((r) => ({ deviceId: r.deviceId, name: r.name, ok: r.ok, msg: r.message })));
      setFrameBump((b) => b + 1);
    }, `Đã thực thi lệnh '${trimmed}' trên ${targetIds.length} máy.`);
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">T</div>
          <div>
            <div className="brand-title">TAKI Studio</div>
            <div className="brand-sub" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="live-dot" /> AI Android Control
            </div>
          </div>
        </div>
        {NAV_GROUPS.map((group) => (
          <React.Fragment key={group.heading}>
            <div className="nav-section">{group.heading}</div>
            {group.items.map((item) => {
              const count = getNavCount(item.id);
              return (
                <button
                  key={item.id}
                  className={`nav-btn ${screen === item.id ? "active" : ""}`}
                  onClick={() => setScreen(item.id)}
                >
                  <span className="nav-btn-left">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                  {count !== null && <span className="nav-pill">{count}</span>}
                </button>
              );
            })}
          </React.Fragment>
        ))}
      </aside>

      <main className="main">
        <div className="topbar">
          <div>
            <h1>{ALL_NAV_ITEMS.find((n) => n.id === screen)?.label}</h1>
            <div className="topbar-sub">
              Điều khiển tập trung trên loopback 127.0.0.1 • Đồng bộ sự kiện seq #{lastSeq}
            </div>
          </div>
          <div className="row">
            <StatusBadge state={wsStatus === "connected" ? "online" : wsStatus === "resyncing" ? "DEGRADED" : "offline"} />
            <button
              className={`btn ${cmdBarOpen ? "btn-primary" : ""}`}
              onClick={() => setCmdBarOpen((v) => !v)}
              title="Mở thanh lệnh nhanh (⌘K / Ctrl+K)"
            >
              ⌘K Lệnh nhanh
            </button>
            <button
              className="btn"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
              title="Đổi giao diện Sáng / Tối"
            >
              {theme === "light" ? "🌙 Tối" : "☀️ Sáng"}
            </button>
            <button
              className="btn"
              onClick={() => setLang((l) => (l === "vi" ? "en" : "vi"))}
              title="Chuyển ngôn ngữ VI / EN"
            >
              {lang === "vi" ? "VI" : "EN"}
            </button>
            <button
              className="btn btn-warn"
              onClick={() => runWithFeedback(() => api.reconcile(), "Đã đối soát tiến trình & phiên chạy thực")}
            >
              <ShieldCheck size={17} /> {lang === "vi" ? "Đối soát máy" : "Reconcile"}
            </button>
            <button className="btn btn-primary" onClick={refreshAll} disabled={loading}>
              <RefreshCw size={17} /> {loading ? (lang === "vi" ? "Đang tải..." : "Loading...") : lang === "vi" ? "Làm mới" : "Refresh"}
            </button>
          </div>
        </div>

        {/* Floating Glass Toasts */}
        {(errorMsg || notice) && (
          <div className="toast-stack">
            {errorMsg && (
              <div className="toast-item err">
                <span>{errorMsg}</span>
                <button
                  className="btn"
                  style={{ minHeight: 30, padding: "2px 10px", fontSize: 12 }}
                  onClick={() => setErrorMsg(null)}
                >
                  Đóng
                </button>
              </div>
            )}
            {notice && (
              <div className="toast-item info">
                <span>{notice}</span>
                <button
                  className="btn"
                  style={{ minHeight: 30, padding: "2px 10px", fontSize: 12, background: "transparent", color: "#fff", borderColor: "rgba(255,255,255,0.25)" }}
                  onClick={() => setNotice(null)}
                >
                  ×
                </button>
              </div>
            )}
          </div>
        )}

        {/* Spotlight Modal Cmd+K giữa màn hình */}
        {cmdBarOpen && (
          <div className="spotlight-backdrop" onClick={() => setCmdBarOpen(false)}>
            <div className="spotlight-modal" onClick={(e) => e.stopPropagation()}>
              <div className="spotlight-header">
                <Bot size={22} color="#2563eb" />
                <input
                  autoFocus
                  className="spotlight-input mono"
                  value={cmdText}
                  onChange={(e) => setCmdText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      void executeQuickCommandLine(cmdText);
                      setCmdBarOpen(false);
                    }
                  }}
                  placeholder="Gõ lệnh nhanh (url https://taki.vn --all, wake --all, swipe up --all)..."
                />
                <span className="kbd-pill">ESC</span>
              </div>
              <div className="spotlight-body">
                <div>
                  <div className="control-group-title" style={{ marginBottom: 8 }}>Lệnh thực thi nhanh</div>
                  <div className="row">
                    {["wake --all", "notify-open --all", "url https://taki.vn --all", "swipe up --all", "stay-awake on --all", "settings"].map((preset) => (
                      <button
                        key={preset}
                        className="btn"
                        style={{ minHeight: 38, padding: "6px 12px", fontSize: 13 }}
                        onClick={() => {
                          setCmdText(preset);
                          void executeQuickCommandLine(preset);
                          setCmdBarOpen(false);
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="control-group-title" style={{ marginBottom: 8 }}>Chuyển nhanh màn hình</div>
                  <div className="row">
                    {ALL_NAV_ITEMS.map((item) => (
                      <button
                        key={item.id}
                        className={`btn ${screen === item.id ? "btn-primary" : ""}`}
                        style={{ minHeight: 38, padding: "6px 12px", fontSize: 13 }}
                        onClick={() => {
                          setScreen(item.id);
                          setCmdBarOpen(false);
                        }}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 02 TỔNG QUAN */}
        {screen === "overview" && (
          <div className="screen-animate">
            <div className="ai-hero">
              <div>
                <h2 className="ai-hero-title">TAKI AI Control Studio</h2>
                <p className="ai-hero-sub">
                  Ra lệnh điều khiển đồng loạt nhiều điện thoại thật &amp; ảo bằng tiếng Việt hoặc lệnh nhanh — chỉ 1 chạm.
                </p>
              </div>
              <div className="ai-hero-input-wrap">
                <Bot size={20} color="#93c5fd" />
                <input
                  className="ai-hero-input"
                  value={heroPrompt}
                  onChange={(e) => setHeroPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || !heroPrompt.trim()) return;
                    const v = heroPrompt.trim();
                    if (/^(url|open|clear|stop-app|swipe|text|wake|notify-|stay-awake|airplane|settings)\b/i.test(v)) {
                      void executeQuickCommandLine(v);
                      setHeroPrompt("");
                    } else {
                      setAiPrompt(v);
                      setScreen("ai");
                      void runWithFeedback(async () => {
                        const res = await api.buildAiPlan(v);
                        setAiProposal(res);
                      }, "Trợ lý AI đã lập kế hoạch kiểm thử — vui lòng duyệt trước khi chạy");
                    }
                  }}
                  placeholder='Thử gõ: "Trên TAKI-02, tăng bộ đếm lên 3" hoặc "url https://taki.vn --all"...'
                />
                <button
                  className="btn btn-primary"
                  style={{ minHeight: 38, padding: "6px 16px" }}
                  onClick={() => {
                    const v = heroPrompt.trim() || "Trên TAKI-02, mở ứng dụng thử, tăng bộ đếm lên 3 và báo cho tôi nếu mở lại mà mất số";
                    if (/^(url|open|clear|stop-app|swipe|text|wake|notify-|stay-awake|airplane|settings)\b/i.test(v)) {
                      void executeQuickCommandLine(v);
                    } else {
                      setAiPrompt(v);
                      setScreen("ai");
                      void runWithFeedback(async () => {
                        const res = await api.buildAiPlan(v);
                        setAiProposal(res);
                      }, "Trợ lý AI đã lập kế hoạch — vui lòng duyệt trước khi chạy");
                    }
                  }}
                >
                  Chạy với AI
                </button>
              </div>
              <div className="row">
                <button className="ai-chip" onClick={() => setScreen("multicontrol")}>
                  📱 Tường nhiều màn hình ({devices.length})
                </button>
                <button className="ai-chip" onClick={quickCreateFourPhones}>
                  ⚡ Khởi tạo nhanh 4 máy
                </button>
                <button className="ai-chip" onClick={() => setCmdBarOpen(true)}>
                  ⌘K Mở Spotlight Lệnh nhanh
                </button>
                <button className="ai-chip" onClick={() => setScreen("guide")}>
                  📖 Hướng dẫn 4 bước
                </button>
              </div>
            </div>
            <div className="card">
              <h3>Thao tác nhanh</h3>
              <div className="quick-bar">
                <button className="btn btn-lg btn-primary" onClick={() => setScreen("create")}>
                  <PlusCircle size={20} /> Tạo điện thoại mới
                </button>
                <button className="btn btn-lg btn-primary" onClick={() => setScreen("multicontrol")}>
                  <Layers size={20} /> Điều khiển nhiều máy cùng lúc
                </button>
                <button
                  className="btn btn-lg btn-warn"
                  onClick={() =>
                    runWithFeedback(async () => {
                      const res = await api.discoverUsbDevices();
                      if (res.count === 0) {
                        setNotice("Chưa phát hiện điện thoại Android thật nào cắm USB (hãy bật USB Debugging trên máy thật).");
                      } else {
                        setNotice(`Đã ghép ${res.count} điện thoại Android thật qua USB vào TAKI!`);
                      }
                    }, "Đã quét xong thiết bị Android thật qua USB.")
                  }
                >
                  <Smartphone size={20} /> Quét máy Android thật (USB)
                </button>
                <button className="btn btn-lg btn-success" onClick={quickCreatePair}>
                  <Zap size={20} /> Tạo nhanh TAKI-01 & TAKI-02
                </button>
                <button
                  className="btn btn-lg"
                  disabled={devices.length === 0}
                  onClick={() => runBatchAction("start", devices.map((d) => d.id))}
                >
                  <Play size={18} /> Bật tất cả ({devices.length})
                </button>
                <button
                  className="btn btn-lg"
                  disabled={devices.length === 0}
                  onClick={() => runBatchAction("stop", devices.map((d) => d.id))}
                >
                  <Square size={18} /> Tắt tất cả
                </button>
                <button
                  className="btn btn-lg btn-warn"
                  disabled={devices.length === 0}
                  onClick={() => runBatchAction("probe", devices.map((d) => d.id))}
                >
                  <Network size={18} /> Đo mạng tất cả
                </button>
              </div>
              <div className="row" style={{ marginTop: 14, paddingTop: 12, borderTop: "1px dashed var(--border)" }}>
                <strong>Kết nối điện thoại Android thật qua Wi-Fi (không cần dây USB):</strong>
                <input
                  className="input mono"
                  style={{ width: 210 }}
                  value={wifiAddr}
                  onChange={(e) => setWifiAddr(e.target.value)}
                  placeholder="192.168.1.50:5555"
                />
                <button
                  className="btn btn-primary"
                  onClick={() =>
                    runWithFeedback(
                      () => api.connectWifiDevice(wifiAddr).then(() => {}),
                      `Đã kết nối máy Android thật qua Wi-Fi (${wifiAddr})`,
                    )
                  }
                >
                  📶 Ghép máy Wi-Fi
                </button>
              </div>
            </div>

            <div className="grid-4">
              <div
                className="card kpi-card ok"
                onClick={() => {
                  setStateFilter("READY");
                  setScreen("grid");
                }}
              >
                <div className="kpi-label">Máy sẵn sàng hoạt động</div>
                <div className="kpi-value">{readyCount}</div>
                <div className="muted">Bấm để lọc máy đang chạy</div>
              </div>
              <div
                className="card kpi-card err"
                onClick={() => {
                  setStateFilter("ERROR");
                  setScreen("grid");
                }}
              >
                <div className="kpi-label">Mất kết nối / Lỗi</div>
                <div className="kpi-value">{errorCount}</div>
                <div className="muted">Bấm để kiểm tra máy lỗi</div>
              </div>
              <div className="card kpi-card warn" onClick={() => setScreen("network")}>
                <div className="kpi-label">Cảnh báo Proxy</div>
                <div className="kpi-value">{proxyErrorCount}</div>
                <div className="muted">{profiles.length} hồ sơ mạng đã lưu</div>
              </div>
              <div className="card kpi-card" onClick={() => setScreen("workers")}>
                <div className="kpi-label">RAM máy chủ / Worker</div>
                <div className="kpi-value">
                  {envReport ? `${envReport.totalMemoryGb} GB` : "..."}
                </div>
                <div className="muted">{workers.length} worker đang quản lý</div>
              </div>
            </div>

            <div className="card">
              <h3>Danh sách điện thoại ảo ({devices.length})</h3>
              {devices.length === 0 ? (
                <p className="muted">
                  Chưa có điện thoại nào. Bấm nút xanh <strong>“Tạo nhanh TAKI-01 & TAKI-02”</strong> ở trên để bắt đầu ngay.
                </p>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Tên máy</th>
                      <th>Mã máy</th>
                      <th>Trạng thái</th>
                      <th>Đường truyền</th>
                      <th>Proxy gắn</th>
                      <th>Thao tác nhanh</th>
                    </tr>
                  </thead>
                  <tbody>
                    {devices.map((d) => (
                      <tr key={d.id}>
                        <td>
                          <strong style={{ fontSize: 16 }}>{d.name}</strong>
                        </td>
                        <td className="mono">{d.id}</td>
                        <td>
                          <StatusBadge state={d.state} />
                        </td>
                        <td>
                          <StatusBadge state={d.networkHealth} />
                        </td>
                        <td className="mono">{d.networkProfileId || "Trực tiếp"}</td>
                        <td>
                          <div className="row">
                            <button
                              className="btn btn-success"
                              onClick={() =>
                                runWithFeedback(() => api.deviceAction(d.id, "start", d.revision), `Đã gửi lệnh bật ${d.name}`)
                              }
                            >
                              <Play size={16} /> Bật
                            </button>
                            <button
                              className="btn"
                              onClick={() =>
                                runWithFeedback(() => api.deviceAction(d.id, "stop", d.revision), `Đã gửi lệnh tắt ${d.name}`)
                              }
                            >
                              <Square size={16} /> Tắt
                            </button>
                            <button
                              className="btn btn-primary"
                              onClick={() => {
                                setSelectedDeviceId(d.id);
                                setScreen("control");
                              }}
                            >
                              <Smartphone size={16} /> Điều khiển
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* 03 LƯỚI ĐIỆN THOẠI */}
        {screen === "grid" && (
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 16 }}>
              <div className="row">
                <input
                  className="input"
                  style={{ width: 280 }}
                  placeholder="Tìm theo tên máy hoặc mã máy..."
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                />
                <select
                  className="select"
                  style={{ width: 200 }}
                  value={stateFilter}
                  onChange={(e) => setStateFilter(e.target.value)}
                >
                  <option value="">Tất cả trạng thái</option>
                  <option value="READY">Sẵn sàng (READY)</option>
                  <option value="STOPPED">Đã tắt (STOPPED)</option>
                  <option value="ERROR">Đang lỗi (ERROR)</option>
                </select>
                <button
                  className="btn"
                  onClick={() =>
                    setSelectedBatchIds(
                      selectedBatchIds.length === devices.length ? [] : devices.map((d) => d.id),
                    )
                  }
                >
                  {selectedBatchIds.length === devices.length && devices.length > 0 ? "Bỏ chọn tất cả" : "Chọn tất cả"}
                </button>
              </div>
              <div className="row">
                <span className="muted">Số cột:</span>
                {[2, 3, 4].map((c) => (
                  <button
                    key={c}
                    className={`btn ${gridCols === c ? "btn-primary" : ""}`}
                    onClick={() => setGridCols(c)}
                  >
                    {c} cột
                  </button>
                ))}
              </div>
            </div>

            {selectedBatchIds.length > 0 && (
              <div className="alert info" style={{ marginBottom: 16 }}>
                <span>
                  Đã chọn <strong>{selectedBatchIds.length}</strong> máy ({selectedBatchIds.join(", ")})
                </span>
                <div className="row">
                  <button className="btn btn-success" onClick={() => runBatchAction("start")}>
                    <Play size={16} /> Bật hàng loạt
                  </button>
                  <button className="btn btn-danger" onClick={() => runBatchAction("stop")}>
                    <Square size={16} /> Tắt hàng loạt
                  </button>
                  <button className="btn btn-warn" onClick={() => runBatchAction("probe")}>
                    <Network size={16} /> Đo proxy hàng loạt
                  </button>
                </div>
              </div>
            )}

            {batchResults.length > 0 && (
              <div className="card" style={{ marginBottom: 16, background: "#f8fafc" }}>
                <strong>Kết quả thao tác hàng loạt gần nhất:</strong>
                <ul style={{ margin: "8px 0 0", paddingLeft: 20 }}>
                  {batchResults.map((r) => (
                    <li key={r.deviceId} className="mono">
                      {r.deviceId}: {r.ok ? "ĐẠT" : "LỖI"} — {r.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${gridCols}, minmax(290px, 1fr))`,
                gap: 16,
              }}
            >
              {devices.map((d) => {
                const checked = selectedBatchIds.includes(d.id);
                return (
                  <div key={d.id} className={`device-card ${checked ? "selected" : ""}`}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <label className="row" style={{ cursor: "pointer" }}>
                        <input type="checkbox" checked={checked} onChange={() => toggleBatchDevice(d.id)} />
                        <span className="device-card-title">{d.name}</span>
                      </label>
                      <StatusBadge state={d.state} />
                    </div>
                    <div className="muted mono">
                      Mã: {d.id} • Phiên chạy: #{d.generation} • Proxy: {d.networkProfileId || "Trực tiếp"}
                    </div>
                    {d.lastError && (
                      <div className="alert err" style={{ padding: "8px 10px", fontSize: 12.5 }}>
                        <span>Lỗi gần nhất: {d.lastError}</span>
                      </div>
                    )}
                    <div
                      style={{
                        height: 140,
                        borderRadius: 12,
                        background: "linear-gradient(180deg, #eff6ff 0%, #e0edff 100%)",
                        border: "1px solid #bfdbfe",
                        display: "grid",
                        placeItems: "center",
                        color: "#1e40af",
                        fontWeight: 600,
                      }}
                    >
                      {d.serial ? `ADB: ${d.serial}` : "Màn hình thu nhỏ (chờ khởi động)"}
                    </div>
                    <div className="device-actions-grid">
                      <button
                        className="btn btn-success"
                        onClick={() =>
                          runWithFeedback(() => api.deviceAction(d.id, "start", d.revision), `Đã gửi lệnh bật ${d.name}`)
                        }
                      >
                        <Play size={16} /> Bật
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceAction(d.id, "stop", d.revision), `Đã gửi lệnh tắt ${d.name}`)
                        }
                      >
                        <Square size={16} /> Tắt
                      </button>
                      <button
                        className="btn btn-primary"
                        onClick={() => {
                          setSelectedDeviceId(d.id);
                          setScreen("control");
                        }}
                      >
                        Mở máy
                      </button>
                    </div>
                    <div className="row" style={{ justifyContent: "space-between", paddingTop: 6, borderTop: "1px dashed var(--border)" }}>
                      <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
                        <input
                          type="checkbox"
                          checked={cloneIncludeData}
                          onChange={(e) => setCloneIncludeData(e.target.checked)}
                        />
                        Kèm dữ liệu
                      </label>
                      <div className="row" style={{ gap: 6 }}>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          className="input"
                          style={{ width: 64, minHeight: 36, padding: "4px 8px" }}
                          value={cloneCount}
                          onChange={(e) => setCloneCount(Math.max(1, Math.min(20, Number(e.target.value))))}
                        />
                        <button
                          className="btn"
                          style={{ minHeight: 36, padding: "6px 10px", fontSize: 13 }}
                          onClick={() =>
                            runWithFeedback(
                              () =>
                                api
                                  .cloneDevice(d.id, { count: cloneCount, includeData: cloneIncludeData })
                                  .then(() => {}),
                              `Đã nhân bản ${cloneCount} máy từ ${d.name}`,
                            )
                          }
                        >
                          Nhân bản
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ĐIỀU KHIỂN NHIỀU MÀN HÌNH CÙNG LÚC */}
        {screen === "multicontrol" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div className="multi-toolbar">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <div className="row">
                  <button
                    className={`btn btn-lg ${multiSyncEnabled ? "btn-success" : "btn-warn"}`}
                    onClick={() => setMultiSyncEnabled((v) => !v)}
                  >
                    <Layers size={19} />{" "}
                    {multiSyncEnabled
                      ? `Đang ĐỒNG BỘ ${multiSelectedIds.length} màn hình`
                      : "Đồng bộ đang TẮT (chỉ chạm 1 máy)"}
                  </button>
                  <button className="btn btn-lg btn-primary" onClick={acquireAllMultiLeases}>
                    <Lock size={18} /> Giữ quyền tất cả ({multiSelectedIds.length})
                  </button>
                  <button className="btn btn-lg" onClick={releaseAllMultiLeases}>
                    <Unlock size={18} /> Trả quyền tất cả
                  </button>
                  <button className="btn btn-lg" onClick={quickCreateFourPhones}>
                    <Zap size={18} /> Tạo nhanh 4 máy (01→04)
                  </button>
                  <button
                    className={`btn btn-lg ${masterFollowerMode ? "btn-primary" : ""}`}
                    onClick={() => setMasterFollowerMode((v) => !v)}
                  >
                    {masterFollowerMode ? "Bố cục: 1 Máy chính + Máy phụ" : "Bố cục: Lưới đều"}
                  </button>
                </div>
                <div className="row">
                  <button
                    className="btn"
                    onClick={() => setMultiSelectedIds(devices.map((d) => d.id))}
                  >
                    Chọn hết ({devices.length})
                  </button>
                  <button className="btn" onClick={() => setMultiSelectedIds([])}>
                    Bỏ chọn
                  </button>
                  {[2, 3, 4, 6].map((cols) => (
                    <button
                      key={cols}
                      className={`btn ${multiCols === cols ? "btn-primary" : ""}`}
                      onClick={() => setMultiCols(cols)}
                    >
                      {cols} máy/hàng
                    </button>
                  ))}
                </div>
              </div>

              <div className="row" style={{ justifyContent: "space-between" }}>
                <div className="row">
                  <button
                    className="btn btn-lg"
                    onClick={() => broadcastMultiInput({ kind: "key", keyCode: "KEYCODE_BACK" })}
                  >
                    <ArrowLeft size={18} /> Quay lại đồng loạt
                  </button>
                  <button
                    className="btn btn-lg"
                    onClick={() => broadcastMultiInput({ kind: "key", keyCode: "KEYCODE_HOME" })}
                  >
                    <Home size={18} /> Home đồng loạt
                  </button>
                  <button
                    className="btn btn-lg"
                    onClick={() => broadcastMultiInput({ kind: "key", keyCode: "KEYCODE_APP_SWITCH" })}
                  >
                    <Layers size={18} /> Đa nhiệm
                  </button>
                  <button
                    className="btn btn-lg"
                    onClick={() =>
                      broadcastMultiInput({ kind: "swipe", x: 0.5, y: 0.78, endX: 0.5, endY: 0.22, durationMs: 260 })
                    }
                  >
                    ⬆ Vuốt lên
                  </button>
                  <button
                    className="btn btn-lg"
                    onClick={() =>
                      broadcastMultiInput({ kind: "swipe", x: 0.5, y: 0.25, endX: 0.5, endY: 0.78, durationMs: 260 })
                    }
                  >
                    ⬇ Vuốt xuống
                  </button>
                  <button
                    className="btn btn-lg"
                    onClick={() => broadcastMultiInput({ kind: "pinch_out" })}
                  >
                    🔍+ Phóng to
                  </button>
                  <button
                    className="btn btn-lg"
                    onClick={() => broadcastMultiInput({ kind: "pinch_in" })}
                  >
                    🔍- Thu nhỏ
                  </button>
                </div>

                <div className="row" style={{ flex: 1, minWidth: 320, justifyContent: "flex-end" }}>
                  <input
                    className="input"
                    style={{ maxWidth: 260 }}
                    value={multiText}
                    onChange={(e) => setMultiText(e.target.value)}
                    placeholder="Gõ tiếng Việt gửi tới mọi máy..."
                  />
                  <button
                    className="btn btn-lg btn-primary"
                    onClick={() => broadcastMultiInput({ kind: "text", text: multiText })}
                  >
                    <Send size={18} /> Gửi chữ tới {multiSelectedIds.length} máy
                  </button>
                </div>
              </div>

              {/* Thanh mô phỏng môi trường chuẩn Android SDK (GPS, Mạng, Pin, Xoay, Tốc độ khung hình) */}
              <div className="qa-env-bar">
                <strong style={{ fontSize: 13.5 }}>Môi trường QA:</strong>
                <select
                  className="select"
                  style={{ width: 195 }}
                  value={qaGpsPreset}
                  onChange={(e) => setQaGpsPreset(e.target.value)}
                >
                  <option value="21.0285,105.8542">GPS: Hà Nội (21.03, 105.85)</option>
                  <option value="10.8231,106.6297">GPS: TP.HCM (10.82, 106.63)</option>
                  <option value="16.0544,108.2022">GPS: Đà Nẵng (16.05, 108.20)</option>
                  <option value="1.3521,103.8198">GPS: Singapore (1.35, 103.82)</option>
                </select>
                <select
                  className="select"
                  style={{ width: 150 }}
                  value={qaNetSpeed}
                  onChange={(e) => setQaNetSpeed(e.target.value as any)}
                >
                  <option value="full">Mạng: Wi-Fi tối đa</option>
                  <option value="lte">Mạng: 4G LTE</option>
                  <option value="umts">Mạng: 3G UMTS</option>
                  <option value="edge">Mạng: 2G EDGE</option>
                </select>
                <label className="row" style={{ gap: 6, fontSize: 13.5, fontWeight: 600 }}>
                  Pin: {qaBattery}%
                  <input
                    type="range"
                    min={5}
                    max={100}
                    value={qaBattery}
                    onChange={(e) => setQaBattery(Number(e.target.value))}
                    style={{ width: 90 }}
                  />
                </label>
                <label className="row" style={{ gap: 6, cursor: "pointer", fontSize: 13.5, fontWeight: 600 }}>
                  <input type="checkbox" checked={qaCharging} onChange={(e) => setQaCharging(e.target.checked)} />
                  Đang sạc
                </label>
                <select
                  className="select"
                  style={{ width: 135 }}
                  value={qaOrientation}
                  onChange={(e) => setQaOrientation(e.target.value as any)}
                >
                  <option value="portrait">Màn hình Dọc</option>
                  <option value="landscape">Màn hình Ngang</option>
                </select>
                <select
                  className="select"
                  style={{ width: 145 }}
                  value={streamIntervalMs}
                  onChange={(e) => setStreamIntervalMs(Number(e.target.value))}
                >
                  <option value={250}>Hình: Nhanh (4 FPS)</option>
                  <option value={450}>Hình: Mượt (2 FPS)</option>
                  <option value={950}>Hình: Tiết kiệm</option>
                </select>
                <button
                  className="btn btn-warn"
                  onClick={() => applyQaEnvToDevices(multiSelectedIds)}
                >
                  Áp dụng cho {multiSelectedIds.length} máy
                </button>
              </div>

              {/* Ghi & Phát lại Macro thao tác trực tiếp */}
              <div className="qa-env-bar">
                <strong style={{ fontSize: 13.5 }}>Macro thao tác:</strong>
                <button
                  className={`btn ${macroRecording ? "btn-danger" : "btn-primary"}`}
                  onClick={() => {
                    if (!macroRecording) {
                      setMacroSteps([]);
                      setMacroLastTs(0);
                      setMacroRecording(true);
                      setNotice("Đang ghi Macro — hãy chạm/vuốt/bấm phím trên màn hình để ghi lại.");
                    } else {
                      setMacroRecording(false);
                      setNotice(`Đã dừng ghi Macro (${macroSteps.length} bước).`);
                    }
                  }}
                >
                  {macroRecording ? `⏹ Dừng ghi (${macroSteps.length} bước)` : "⏺ Ghi thao tác"}
                </button>
                <label className="row" style={{ gap: 6, fontSize: 13.5, fontWeight: 600 }}>
                  Số vòng:
                  <input
                    type="number"
                    min={1}
                    max={10}
                    className="input"
                    style={{ width: 64, minHeight: 38, padding: "4px 8px" }}
                    value={macroLoops}
                    onChange={(e) => setMacroLoops(Math.max(1, Math.min(10, Number(e.target.value))))}
                  />
                </label>
                <button
                  className="btn btn-success"
                  disabled={macroPlaying || macroSteps.length === 0}
                  onClick={() => void replayMacro()}
                >
                  {macroPlaying ? "Đang phát lại..." : `▶ Phát lại ${macroSteps.length} bước trên ${multiSelectedIds.length} máy`}
                </button>
                {macroSteps.length > 0 && (
                  <button className="btn" onClick={() => setMacroSteps([])}>
                    Xóa Macro
                  </button>
                )}
              </div>

              {multiResults.length > 0 && (
                <div className="sync-status-strip">
                  {multiResults.map((r) => (
                    <span key={r.deviceId} className={`badge ${r.ok ? "ok" : "warn"}`}>
                      {r.name}: {r.msg}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div
              className={masterFollowerMode ? "master-follower-layout" : "multi-wall-grid"}
              style={
                masterFollowerMode
                  ? undefined
                  : { gridTemplateColumns: `repeat(${multiCols}, minmax(200px, 1fr))` }
              }
            >
              {devices.map((d) => {
                const isSelected = multiSelectedIds.includes(d.id);
                const hasLease = Boolean(multiLeases[d.id]?.token);
                const showRipple = multiRipple && (multiSyncEnabled ? isSelected : false);
                return (
                  <div key={d.id} className={`mini-phone-card ${isSelected ? "synced" : ""}`}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <label className="row" style={{ cursor: "pointer", gap: 8 }}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleMultiDevice(d.id)}
                        />
                        <strong style={{ fontSize: 16 }}>{d.name}</strong>
                      </label>
                      <StatusBadge state={hasLease ? "READY" : d.state} />
                    </div>

                    <div
                      className="mini-phone-screen"
                      onPointerDown={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        setPointerStart({
                          x: Number(((e.clientX - rect.left) / rect.width).toFixed(4)),
                          y: Number(((e.clientY - rect.top) / rect.height).toFixed(4)),
                          px: e.clientX,
                          py: e.clientY,
                          ts: Date.now(),
                        });
                      }}
                      onPointerUp={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const endX = Number(((e.clientX - rect.left) / rect.width).toFixed(4));
                        const endY = Number(((e.clientY - rect.top) / rect.height).toFixed(4));
                        const holdMs = pointerStart ? Date.now() - pointerStart.ts : 0;
                        if (pointerStart && Math.hypot(e.clientX - pointerStart.px, e.clientY - pointerStart.py) >= 18) {
                          void broadcastMultiInput(
                            { kind: "swipe", x: pointerStart.x, y: pointerStart.y, endX, endY, durationMs: 260 },
                            d.id,
                          );
                        } else if (pointerStart && holdMs >= 480) {
                          // Giữ lâu (Long-Press) gửi swipe đứng yên 650ms như giữ ngón tay trên máy thật
                          void broadcastMultiInput(
                            { kind: "swipe", x: endX, y: endY, endX, endY, durationMs: 650 },
                            d.id,
                          );
                        } else {
                          void broadcastMultiInput({ kind: "tap", x: endX, y: endY }, d.id);
                        }
                        setPointerStart(null);
                      }}
                      onWheel={(e) => {
                        e.preventDefault();
                        if (e.ctrlKey || e.metaKey) {
                          void broadcastMultiInput({ kind: e.deltaY < 0 ? "pinch_out" : "pinch_in" }, d.id);
                          return;
                        }
                        const scrollDown = e.deltaY > 0;
                        void broadcastMultiInput(
                          {
                            kind: "swipe",
                            x: 0.5,
                            y: scrollDown ? 0.72 : 0.28,
                            endX: 0.5,
                            endY: scrollDown ? 0.28 : 0.72,
                            durationMs: 220,
                          },
                          d.id,
                        );
                      }}
                    >
                      <LivePhoneFeed
                        deviceId={d.id}
                        active={Boolean(d.serial) && d.state === "READY"}
                        intervalMs={streamIntervalMs}
                        refreshTrigger={frameBump}
                      />
                      <div className="row screen-overlay-bar" style={{ justifyContent: "space-between" }}>
                        <span className="mono" style={{ fontWeight: 700 }}>{d.serial || d.id}</span>
                        <span className="mono">{hasLease ? "🔒 Đã giữ" : "Chỉ xem"}</span>
                      </div>
                      {!(d.serial && d.state === "READY") && (
                        <div style={{ textAlign: "center", color: "#1e3a8a", fontWeight: 600, fontSize: 13 }}>
                          Chờ bật máy để hiển thị màn hình Android thật
                        </div>
                      )}
                      <div className="screen-overlay-bar mono">
                        {d.networkProfileId || "Trực tiếp"} • Gen #{d.generation}
                      </div>

                      {showRipple && (
                        <span
                          key={`${d.id}-${multiRipple.ts}`}
                          className="tap-ripple"
                          style={{ left: `${multiRipple.x * 100}%`, top: `${multiRipple.y * 100}%` }}
                        />
                      )}
                    </div>

                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <button
                        className="btn btn-success"
                        style={{ flex: 1, minHeight: 38, padding: "6px 10px" }}
                        onClick={() =>
                          runWithFeedback(() => api.deviceAction(d.id, "start", d.revision), `Đã gửi lệnh bật ${d.name}`)
                        }
                      >
                        <Play size={14} /> Bật
                      </button>
                      <button
                        className="btn"
                        style={{ flex: 1, minHeight: 38, padding: "6px 10px" }}
                        onClick={() =>
                          runWithFeedback(() => api.deviceAction(d.id, "stop", d.revision), `Đã gửi lệnh tắt ${d.name}`)
                        }
                      >
                        <Square size={14} /> Tắt
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 04 TẠO MÁY */}
        {screen === "create" && (
          <div className="card" style={{ maxWidth: 740 }}>
            <h3>Tạo điện thoại Android ảo độc lập</h3>
            <div style={{ display: "grid", gap: 14 }}>
              <label className="field-label">
                Tên hiển thị (VD: TAKI-01, TAKI-02)
                <input className="input" value={newDevName} onChange={(e) => setNewDevName(e.target.value)} />
              </label>
              <label className="field-label">
                Mã thiết bị cố định (VD: dev_a, dev_b)
                <input className="input mono" value={newDevId} onChange={(e) => setNewDevId(e.target.value)} />
              </label>
              <label className="field-label">
                Nền tảng chạy
                <select className="select" value={newDevProvider} onChange={(e) => setNewDevProvider(e.target.value)}>
                  <option value="mac-avd">mac-avd (Ưu tiên ARM64 trên Mac M4)</option>
                  <option value="linux-avd">linux-avd (Linux KVM)</option>
                  <option value="linux-docker-android">linux-docker-android</option>
                  <option value="linux-redroid">linux-redroid</option>
                </select>
              </label>
              <label className="field-label">
                Ảnh hệ thống Android (System Image)
                <select className="select mono" value={newDevImage} onChange={(e) => setNewDevImage(e.target.value)}>
                  <option value="system-images;android-34;google_apis;arm64-v8a">
                    Android 14 Google APIs ARM64 (đã cài sẵn — nhẹ, chạy mượt)
                  </option>
                  <option value="system-images;android-34;google_apis_playstore;arm64-v8a">
                    Android 14 kèm Google Play Store ARM64 (cần tải thêm qua sdkmanager)
                  </option>
                </select>
              </label>
              <label className="field-label">
                27 hồ sơ phần cứng &amp; màn hình QA chuẩn Android AVD ({deviceProfiles.length} mẫu)
                <div className="row" style={{ marginBottom: 6 }}>
                  {[
                    { id: "", label: "Tất cả (27)" },
                    { id: "phone", label: "Phone (11)" },
                    { id: "compact", label: "Compact (4)" },
                    { id: "foldable", label: "Foldable (4)" },
                    { id: "tablet", label: "Tablet (4)" },
                    { id: "gaming", label: "Gaming & Dọc (4)" },
                  ].map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={`btn ${profileCatFilter === c.id ? "btn-primary" : ""}`}
                      style={{ minHeight: 36, padding: "6px 12px", fontSize: 13 }}
                      onClick={() => setProfileCatFilter(c.id)}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
                <select
                  className="select"
                  value={selectedProfileId}
                  onChange={(e) => {
                    setSelectedProfileId(e.target.value);
                    const found = deviceProfiles.find((p) => p.id === e.target.value);
                    if (found) setNewDevRam(found.ramMb);
                  }}
                >
                  {deviceProfiles
                    .filter((p) => !profileCatFilter || p.category === profileCatFilter)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.manufacturer}) — {p.width}×{p.height} @ {p.dpi}dpi • {p.ramMb}MB RAM • {p.cpuCores} vCPU
                        {p.foldable ? " [Foldable]" : ""}
                      </option>
                    ))}
                </select>
              </label>
              <div className="row">
                <label className="field-label" style={{ width: 170 }}>
                  Số lượng tạo (1–20)
                  <input
                    type="number"
                    min={1}
                    max={20}
                    className="input"
                    value={batchCreateCount}
                    onChange={(e) => setBatchCreateCount(Math.max(1, Math.min(20, Number(e.target.value))))}
                  />
                </label>
                <label className="row" style={{ cursor: "pointer", marginTop: 22, fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={batchRandomProfiles}
                    onChange={(e) => setBatchRandomProfiles(e.target.checked)}
                  />
                  Ngẫu nhiên hồ sơ cho từng máy khi tạo hàng loạt
                </label>
              </div>
              <label className="field-label">
                RAM (MB) — Dự kiến dung lượng đĩa: 12 GB độc lập
                <input
                  type="number"
                  className="input"
                  value={newDevRam}
                  onChange={(e) => setNewDevRam(Number(e.target.value))}
                />
              </label>
              <div className="row">
                <label className="field-label" style={{ flex: 1 }}>
                  VM Heap (MB)
                  <select className="select" value={newDevVmHeap} onChange={(e) => setNewDevVmHeap(Number(e.target.value))}>
                    <option value={256}>256 MB (nhẹ)</option>
                    <option value={384}>384 MB (khuyên dùng)</option>
                    <option value={512}>512 MB (app nặng)</option>
                  </select>
                </label>
                <label className="field-label" style={{ flex: 1 }}>
                  Tần số quét màn hình
                  <select className="select" value={newDevRefreshHz} onChange={(e) => setNewDevRefreshHz(Number(e.target.value))}>
                    <option value={60}>60 Hz (ổn định)</option>
                    <option value={90}>90 Hz</option>
                    <option value={120}>120 Hz</option>
                  </select>
                </label>
                <label className="row" style={{ cursor: "pointer", marginTop: 22, fontWeight: 600 }}>
                  <input type="checkbox" checked={newDevVulkan} onChange={(e) => setNewDevVulkan(e.target.checked)} />
                  Bật Vulkan (tắt mặc định để tương thích tốt hơn)
                </label>
                <label className="row" style={{ cursor: "pointer", marginTop: 22, fontWeight: 600 }}>
                  <input type="checkbox" checked={newDevAudio} onChange={(e) => setNewDevAudio(e.target.checked)} />
                  Bật Âm thanh &amp; Micro (Audio/Mic)
                </label>
              </div>
              <label className="field-label">
                Hồ sơ Proxy (tùy chọn)
                <select className="select" value={newDevProfile} onChange={(e) => setNewDevProfile(e.target.value)}>
                  <option value="">Không gắn proxy (Trực tiếp)</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.protocol}://{p.host}:{p.port})
                    </option>
                  ))}
                </select>
              </label>
              <div className="alert info">
                Tóm tắt: Tạo máy <strong>{newDevName}</strong> ({newDevId}) trên {newDevProvider}, RAM {newDevRam} MB, thư mục dữ liệu riêng biệt.
              </div>
              <div className="row">
                <button
                  className="btn btn-lg btn-primary"
                  onClick={() =>
                    runWithFeedback(
                      async () => {
                        if (batchCreateCount > 1) {
                          await api.batchCreateDevices({
                            prefix: newDevName,
                            count: batchCreateCount,
                            provider: newDevProvider,
                            profileId: selectedProfileId,
                            randomProfiles: batchRandomProfiles,
                            category: profileCatFilter || undefined,
                            systemImage: newDevImage,
                            networkProfileId: newDevProfile || undefined,
                          });
                          return;
                        }
                        const picked = deviceProfiles.find((p) => p.id === selectedProfileId);
                        await api.createDevice({
                          id: newDevId,
                          name: newDevName,
                          provider: newDevProvider,
                          networkProfileId: newDevProfile || undefined,
                          spec: {
                            profileId: picked?.id || selectedProfileId,
                            systemImage: newDevImage,
                            width: picked?.width || 720,
                            height: picked?.height || 1280,
                            dpi: picked?.dpi || 320,
                            ramMb: newDevRam,
                            vmHeapMb: newDevVmHeap,
                            refreshRateHz: newDevRefreshHz,
                            vulkanEnabled: newDevVulkan,
                            enableAudio: newDevAudio,
                            cpuCores: picked?.cpuCores || 4,
                            diskGb: picked?.diskGb || 8,
                          },
                        });
                      },
                      batchCreateCount > 1
                        ? `Đã tạo hàng loạt ${batchCreateCount} máy (${newDevName}-01 → ${String(batchCreateCount).padStart(2, "0")})`
                        : `Đã tạo thiết bị ${newDevName} (${newDevId})`,
                    )
                  }
                >
                  <PlusCircle size={20} /> {batchCreateCount > 1 ? `Tạo hàng loạt ${batchCreateCount} máy` : "Tạo điện thoại ảo ngay"}
                </button>
                <button className="btn btn-lg btn-success" onClick={quickCreatePair}>
                  <Zap size={20} /> Tạo nhanh cả 2 máy TAKI-01 & TAKI-02
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 05 ĐIỀU KHIỂN */}
        {screen === "control" && (
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 18 }}>
              <div className="row">
                <span style={{ fontWeight: 700 }}>Chọn máy điều khiển:</span>
                <select
                  className="select"
                  style={{ width: 260 }}
                  value={selectedDevice?.id || ""}
                  onChange={(e) => {
                    setSelectedDeviceId(e.target.value);
                    setActiveLease(null);
                  }}
                >
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.id})
                    </option>
                  ))}
                </select>
                {selectedDevice && <StatusBadge state={selectedDevice.state} />}
              </div>
              <StatusBadge state={activeLease?.token ? "READY" : "DEGRADED"} />
            </div>

            {selectedDevice ? (
              <div className="row" style={{ alignItems: "flex-start", gap: 24 }}>
                <div
                  className="device-screen"
                  style={{ overflow: "hidden" }}
                  onClick={(e) => {
                    if (!activeLease?.token) {
                      setErrorMsg("Bạn đang ở chế độ Chỉ xem. Bấm nút lớn 'Giữ quyền điều khiển' ở bên phải trước khi chạm.");
                      return;
                    }
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = Number(((e.clientX - rect.left) / rect.width).toFixed(4));
                    const y = Number(((e.clientY - rect.top) / rect.height).toFixed(4));
                    runWithFeedback(
                      async () => {
                        await api.sendInput(selectedDevice.id, {
                          leaseToken: activeLease.token,
                          generation: selectedDevice.generation,
                          kind: "tap",
                          x,
                          y,
                        });
                        setFrameBump((b) => b + 1);
                      },
                      `Đã gửi chạm (${x}, ${y}) tới ${selectedDevice.name}`,
                    );
                  }}
                >
                  <LivePhoneFeed
                    deviceId={selectedDevice.id}
                    active={Boolean(selectedDevice.serial) && selectedDevice.state === "READY"}
                    intervalMs={600}
                    refreshTrigger={frameBump}
                  />
                  <div className="row screen-overlay-bar" style={{ justifyContent: "space-between" }}>
                    <strong style={{ fontSize: 14 }}>{selectedDevice.name}</strong>
                    <span className="mono">{selectedDevice.serial || "Chưa chạy"}</span>
                  </div>
                  {!(selectedDevice.serial && selectedDevice.state === "READY") && (
                    <div style={{ textAlign: "center", color: "#1e3a8a", fontWeight: 600, padding: "0 12px" }}>
                      {activeLease?.token
                        ? "Đang giữ quyền điều khiển — Bật máy để thấy màn hình thật"
                        : "Chế độ Chỉ xem — Bấm 'Giữ quyền điều khiển' để thao tác"}
                    </div>
                  )}
                  <div className="screen-overlay-bar mono">
                    Mã: {selectedDevice.id} • Gen #{selectedDevice.generation}
                  </div>
                </div>

                <div className="control-panel">
                  <div className="control-group">
                    <div className="control-group-title">1. Quyền giữ máy & Nguồn</div>
                    <div className="row">
                      <button
                        className="btn btn-lg btn-primary"
                        onClick={() =>
                          runWithFeedback(async () => {
                            const lease = await api.acquireLease(selectedDevice.id, "operator-mac", "control");
                            setActiveLease(lease);
                          }, `Đã giữ quyền điều khiển ${selectedDevice.name}`)
                        }
                      >
                        <Lock size={18} /> Giữ quyền điều khiển
                      </button>
                      <button
                        className="btn btn-lg"
                        onClick={() =>
                          runWithFeedback(async () => {
                            if (activeLease?.id) await api.releaseLease(activeLease.id);
                            setActiveLease(null);
                          }, "Đã trả quyền — chuyển sang chế độ chỉ xem")
                        }
                      >
                        <Unlock size={18} /> Chuyển chỉ xem
                      </button>
                    </div>
                  </div>

                  <div className="control-group">
                    <div className="control-group-title">2. Phím điều hướng Android</div>
                    <div className="row">
                      <button
                        className="btn btn-lg"
                        disabled={!activeLease?.token}
                        onClick={() =>
                          runWithFeedback(
                            () =>
                              api.sendInput(selectedDevice.id, {
                                leaseToken: activeLease.token,
                                generation: selectedDevice.generation,
                                kind: "key",
                                keyCode: "KEYCODE_BACK",
                              }),
                            "Đã bấm phím Quay lại",
                          )
                        }
                      >
                        <ArrowLeft size={18} /> Quay lại
                      </button>
                      <button
                        className="btn btn-lg"
                        disabled={!activeLease?.token}
                        onClick={() =>
                          runWithFeedback(
                            () =>
                              api.sendInput(selectedDevice.id, {
                                leaseToken: activeLease.token,
                                generation: selectedDevice.generation,
                                kind: "key",
                                keyCode: "KEYCODE_HOME",
                              }),
                            "Đã bấm Màn hình chính",
                          )
                        }
                      >
                        <Home size={18} /> Màn hình chính
                      </button>
                      <button
                        className="btn btn-lg"
                        disabled={!activeLease?.token}
                        onClick={() =>
                          runWithFeedback(
                            () =>
                              api.sendInput(selectedDevice.id, {
                                leaseToken: activeLease.token,
                                generation: selectedDevice.generation,
                                kind: "key",
                                keyCode: "KEYCODE_APP_SWITCH",
                              }),
                            "Đã bấm Đa nhiệm",
                          )
                        }
                      >
                        <Layers size={18} /> Đa nhiệm
                      </button>
                    </div>
                  </div>

                  <div className="control-group">
                    <div className="control-group-title">3. Nhập văn bản tiếng Việt</div>
                    <div className="row">
                      <input
                        className="input"
                        style={{ flex: 1 }}
                        value={controlText}
                        onChange={(e) => setControlText(e.target.value)}
                        placeholder="Nhập văn bản tiếng Việt..."
                      />
                      <button
                        className="btn btn-lg btn-primary"
                        disabled={!activeLease?.token}
                        onClick={() =>
                          runWithFeedback(
                            () =>
                              api.sendInput(selectedDevice.id, {
                                leaseToken: activeLease.token,
                                generation: selectedDevice.generation,
                                kind: "text",
                                text: controlText,
                              }),
                            `Đã gửi văn bản tiếng Việt tới ${selectedDevice.name}`,
                          )
                        }
                      >
                        <Send size={18} /> Gửi chữ
                      </button>
                    </div>
                  </div>

                  <div className="control-group">
                    <div className="control-group-title">4. Phím cứng, scrcpy 60 FPS & Mô phỏng Cuộc gọi / SMS QA</div>
                    <div className="row">
                      <button
                        className="btn"
                        disabled={!activeLease?.token}
                        onClick={() =>
                          runWithFeedback(
                            () =>
                              api.sendInput(selectedDevice.id, {
                                leaseToken: activeLease.token,
                                generation: selectedDevice.generation,
                                kind: "key",
                                keyCode: "KEYCODE_VOLUME_UP",
                              }),
                            "Đã bấm Tăng âm lượng",
                          )
                        }
                      >
                        🔊 Tăng âm
                      </button>
                      <button
                        className="btn"
                        disabled={!activeLease?.token}
                        onClick={() =>
                          runWithFeedback(
                            () =>
                              api.sendInput(selectedDevice.id, {
                                leaseToken: activeLease.token,
                                generation: selectedDevice.generation,
                                kind: "key",
                                keyCode: "KEYCODE_VOLUME_DOWN",
                              }),
                            "Đã bấm Giảm âm lượng",
                          )
                        }
                      >
                        🔉 Giảm âm
                      </button>
                      <button
                        className="btn"
                        disabled={!activeLease?.token}
                        onClick={() =>
                          runWithFeedback(
                            () =>
                              api.sendInput(selectedDevice.id, {
                                leaseToken: activeLease.token,
                                generation: selectedDevice.generation,
                                kind: "key",
                                keyCode: "KEYCODE_POWER",
                              }),
                            "Đã bấm nút Nguồn (Power)",
                          )
                        }
                      >
                        ⏻ Nguồn
                      </button>
                      <a
                        className="btn"
                        href={`${api.baseUrl}/devices/${selectedDevice.id}/frame?download=1`}
                        download={`${selectedDevice.id}-screen.png`}
                        style={{ textDecoration: "none" }}
                      >
                        📷 Lưu ảnh PNG
                      </a>
                      <button
                        className="btn btn-primary"
                        onClick={() =>
                          runWithFeedback(
                            () => api.openScrcpy(selectedDevice.id),
                            `Đã mở cửa sổ scrcpy 60 FPS cho ${selectedDevice.name}`,
                          )
                        }
                      >
                        📺 Mở scrcpy 60 FPS
                      </button>
                      <button
                        className="btn btn-danger"
                        disabled={recordingMp4}
                        onClick={async () => {
                          setRecordingMp4(true);
                          setErrorMsg(null);
                          try {
                            const blob = await api.recordScreenMp4(selectedDevice.id, 5);
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = `${selectedDevice.id}-recording.mp4`;
                            a.click();
                            setNotice(`Đã ghi hình 5 giây và tải xuống ${selectedDevice.id}-recording.mp4`);
                          } catch (err: any) {
                            setErrorMsg(err?.message || "Ghi hình MP4 thất bại.");
                          } finally {
                            setRecordingMp4(false);
                          }
                        }}
                      >
                        {recordingMp4 ? "⏺ Đang ghi 5s..." : "⏺ Ghi hình MP4 (5s)"}
                      </button>
                      <button
                        className={`btn ${directKeyboardOn ? "btn-success" : ""}`}
                        disabled={!activeLease?.token}
                        onClick={() => setDirectKeyboardOn((v) => !v)}
                      >
                        {directKeyboardOn ? "⌨️ Bàn phím trực tiếp: BẬT" : "⌨️ Bàn phím trực tiếp: TẮT"}
                      </button>
                    </div>
                    <div className="row" style={{ marginTop: 4 }}>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(
                            () => api.applySensors(selectedDevice.id, { shake: true }),
                            `Đã mô phỏng lắc máy (gia tốc kế) trên ${selectedDevice.name}`,
                          )
                        }
                      >
                        📳 Lắc máy
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(
                            () => api.applySensors(selectedDevice.id, { fingerprintId: 1 }),
                            `Đã chạm vân tay QA (#1) trên ${selectedDevice.name}`,
                          )
                        }
                      >
                        👆 Vân tay QA #1
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(
                            () => api.applySensors(selectedDevice.id, { lightLux: 15000 }),
                            `Đã đặt cảm biến ánh sáng Ngoài trời (15.000 lux)`,
                          )
                        }
                      >
                        ☀️ Ngoài trời
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(
                            () => api.applySensors(selectedDevice.id, { lightLux: 10 }),
                            `Đã đặt cảm biến ánh sáng Ban đêm (10 lux)`,
                          )
                        }
                      >
                        🌙 Ban đêm
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(
                            () => api.applySensors(selectedDevice.id, { proximityCm: 0 }),
                            `Đã đặt cảm biến tiệm cận Áp tai (0 cm)`,
                          )
                        }
                      >
                        📞 Áp tai (0cm)
                      </button>
                    </div>
                    <div className="row" style={{ marginTop: 4 }}>
                      <input
                        className="input"
                        style={{ width: 150 }}
                        value={qaPhoneNum}
                        onChange={(e) => setQaPhoneNum(e.target.value)}
                        placeholder="Số điện thoại..."
                      />
                      <input
                        className="input"
                        style={{ flex: 1, minWidth: 180 }}
                        value={qaSmsText}
                        onChange={(e) => setQaSmsText(e.target.value)}
                        placeholder="Nội dung SMS OTP..."
                      />
                      <button
                        className="btn btn-success"
                        onClick={() =>
                          runWithFeedback(
                            () => api.simulateTelephony(selectedDevice.id, { kind: "sms", phoneNumber: qaPhoneNum, message: qaSmsText }),
                            `Đã gửi SMS QA tới ${selectedDevice.name}`,
                          )
                        }
                      >
                        Gửi SMS QA
                      </button>
                      <button
                        className="btn btn-warn"
                        onClick={() =>
                          runWithFeedback(
                            () => api.simulateTelephony(selectedDevice.id, { kind: "call", phoneNumber: qaPhoneNum }),
                            `Đang giả lập cuộc gọi đến ${selectedDevice.name}`,
                          )
                        }
                      >
                        Gọi đến QA
                      </button>
                    </div>
                    <div className="row" style={{ marginTop: 4 }}>
                      <button
                        className="btn btn-success"
                        onClick={() =>
                          runWithFeedback(
                            () => api.optimizeDevice(selectedDevice.id, { animationScale: 0.5 }).then(() => {}),
                            `Đã tối ưu mượt (hoạt ảnh 0.5× + tự bật Wi-Fi) cho ${selectedDevice.name} không cần khởi động lại`,
                          )
                        }
                      >
                        ⚡ Tối ưu mượt 0.5×
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(
                            () => api.trimBloat(selectedDevice.id).then(() => {}),
                            `Đã dọn app rác hệ thống (giữ nguyên GMS/Play Store/Chrome/Gboard) trên ${selectedDevice.name}`,
                          )
                        }
                      >
                        🧹 Dọn app rác
                      </button>
                    </div>
                    <div className="row" style={{ marginTop: 4 }}>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceCommand(selectedDevice.id, "wake_unlock").then(() => {}), "Đã đánh thức & mở khóa màn hình")
                        }
                      >
                        🔓 Đánh thức
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceCommand(selectedDevice.id, "notify_open").then(() => {}), "Đã kéo thanh thông báo")
                        }
                      >
                        🔔 Kéo thông báo
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceCommand(selectedDevice.id, "notify_close").then(() => {}), "Đã đóng thông báo")
                        }
                      >
                        Đóng thông báo
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceCommand(selectedDevice.id, "open_settings").then(() => {}), "Đã mở Cài đặt Android")
                        }
                      >
                        ⚙️ Cài đặt Android
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceCommand(selectedDevice.id, "stay_awake_on").then(() => {}), "Đã bật giữ màn hình luôn sáng")
                        }
                      >
                        💡 Luôn sáng
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceCommand(selectedDevice.id, "airplane_on").then(() => {}), "Đã bật chế độ Máy bay")
                        }
                      >
                        ✈️ Máy bay Bật
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(() => api.deviceCommand(selectedDevice.id, "airplane_off").then(() => {}), "Đã tắt chế độ Máy bay")
                        }
                      >
                        ✈️ Máy bay Tắt
                      </button>
                    </div>
                    <div className="row" style={{ marginTop: 4 }}>
                      <input
                        className="input mono"
                        style={{ flex: 1 }}
                        value={quickUrl}
                        onChange={(e) => setQuickUrl(e.target.value)}
                        placeholder="https://... hoặc deep-link"
                      />
                      <button
                        className="btn btn-primary"
                        onClick={() =>
                          runWithFeedback(
                            () => api.deviceCommand(selectedDevice.id, "open_url", quickUrl).then(() => {}),
                            `Đã mở liên kết ${quickUrl} trên ${selectedDevice.name}`,
                          )
                        }
                      >
                        🌐 Mở URL
                      </button>
                      <button
                        className="btn"
                        onClick={() => document.getElementById("taki-camera-poster-input")?.click()}
                      >
                        📷 Nạp ảnh QR vào Camera ảo
                      </button>
                      <input
                        id="taki-camera-poster-input"
                        type="file"
                        accept="image/*"
                        style={{ display: "none" }}
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file || !selectedDevice) return;
                          const ab = await file.arrayBuffer();
                          const bytes = new Uint8Array(ab);
                          let bin = "";
                          for (let i = 0; i < bytes.length; i += 0x8000) {
                            bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                          }
                          await runWithFeedback(
                            () => api.setCameraPoster(selectedDevice.id, file.name, btoa(bin), "wall").then(() => {}),
                            `Đã nạp '${file.name}' vào Camera ảo của ${selectedDevice.name}`,
                          );
                          e.target.value = "";
                        }}
                      />
                    </div>
                    <div className="row" style={{ marginTop: 4 }}>
                      <button
                        className="btn btn-warn"
                        onClick={() =>
                          runWithFeedback(() => api.probeNetwork(selectedDevice.id), `Đã đo kiểm tra mạng cho ${selectedDevice.name}`)
                        }
                      >
                        <Network size={17} /> Đo mạng máy này
                      </button>
                      <button className="btn" onClick={() => setScreen("apps")}>
                        <FolderUp size={17} /> Cài APK &amp; Tệp
                      </button>
                      <button className="btn" onClick={() => setScreen("snapshots")}>
                        <Archive size={17} /> Tạo bản lưu
                      </button>
                    </div>
                    <div className="row" style={{ marginTop: 6 }}>
                      <input
                        className="input mono"
                        style={{ flex: 1 }}
                        value={logcatFilter}
                        onChange={(e) => setLogcatFilter(e.target.value)}
                        placeholder="Lọc logcat theo từ khóa (vd: ActivityManager, Error)..."
                      />
                      <button
                        className="btn"
                        onClick={() =>
                          runWithFeedback(async () => {
                            const res = await api.getLogcat(selectedDevice.id, logcatFilter || undefined, 100);
                            setLogcatLines(res.lines);
                          }, `Đã tải logcat từ ${selectedDevice.name}`)
                        }
                      >
                        Xem Logcat
                      </button>
                    </div>
                    {logcatLines.length > 0 && (
                      <pre
                        className="mono"
                        style={{
                          maxHeight: 160,
                          overflow: "auto",
                          background: "#0f172a",
                          color: "#e2e8f0",
                          padding: 10,
                          borderRadius: 10,
                          margin: 0,
                          fontSize: 11.5,
                        }}
                      >
                        {logcatLines.join("\n")}
                      </pre>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <p className="muted">Chưa có thiết bị nào. Vào mục 02 Tổng quan hoặc 04 Tạo máy để tạo trước.</p>
            )}
          </div>
        )}

        {/* 06 MẠNG & PROXY */}
        {screen === "network" && (
          <div className="grid-2">
            <div className="card">
              <h3>Tạo hồ sơ Proxy mới</h3>
              <div style={{ display: "grid", gap: 12 }}>
                <label className="field-label">
                  Tên hồ sơ
                  <input className="input" value={netName} onChange={(e) => setNetName(e.target.value)} />
                </label>
                <label className="field-label">
                  Giao thức
                  <select className="select" value={netProtocol} onChange={(e) => setNetProtocol(e.target.value)}>
                    <option value="http">HTTP</option>
                    <option value="https">HTTPS</option>
                    <option value="socks5">SOCKS5 (qua GOST loopback)</option>
                    <option value="direct">Trực tiếp</option>
                  </select>
                </label>
                <div className="row">
                  <label className="field-label" style={{ flex: 2 }}>
                    Máy chủ (Host)
                    <input className="input" value={netHost} onChange={(e) => setNetHost(e.target.value)} />
                  </label>
                  <label className="field-label" style={{ flex: 1 }}>
                    Cổng (Port)
                    <input className="input" type="number" value={netPort} onChange={(e) => setNetPort(Number(e.target.value))} />
                  </label>
                </div>
                <div className="row">
                  <input className="input" style={{ flex: 1 }} placeholder="Tài khoản (lưu Keychain)" value={netUser} onChange={(e) => setNetUser(e.target.value)} />
                  <input className="input" style={{ flex: 1 }} type="password" placeholder="Mật khẩu (không lưu DB)" value={netPass} onChange={(e) => setNetPass(e.target.value)} />
                </div>
                <button
                  className="btn btn-lg btn-primary"
                  onClick={() =>
                    runWithFeedback(
                      () =>
                        api.createNetworkProfile({
                          name: netName,
                          protocol: netProtocol,
                          host: netHost,
                          port: netPort,
                          username: netUser || undefined,
                          password: netPass || undefined,
                        }),
                      "Đã lưu hồ sơ Proxy mới (bí mật được bảo vệ trong kho riêng)",
                    )
                  }
                >
                  Lưu hồ sơ Proxy
                </button>
              </div>
            </div>

            <div className="card">
              <h3>Kiểm chứng đường truyền gần nhất ({probes.length})</h3>
              <div className="row" style={{ marginBottom: 14 }}>
                {devices.map((d) => (
                  <button
                    key={d.id}
                    className="btn btn-warn"
                    onClick={() => runWithFeedback(() => api.probeNetwork(d.id), `Đã đo kiểm tra proxy cho ${d.name}`)}
                  >
                    <Network size={16} /> Đo {d.name}
                  </button>
                ))}
              </div>
              <table className="table">
                <thead>
                  <tr>
                    <th>Máy</th>
                    <th>Proxy</th>
                    <th>Kết quả</th>
                    <th>IP quan sát</th>
                    <th>HTTP</th>
                  </tr>
                </thead>
                <tbody>
                  {probes.slice(0, 8).map((p, idx) => (
                    <tr key={idx}>
                      <td className="mono">{p.deviceId}</td>
                      <td className="mono">{p.profileId || "direct"}</td>
                      <td>
                        <StatusBadge state={p.ok ? "ok" : "FAILED"} />
                      </td>
                      <td className="mono">{p.observedIp || "-"}</td>
                      <td className="mono">{p.protocols?.http}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 07 ỨNG DỤNG & TỆP */}
        {screen === "apps" && (
          <div style={{ display: "grid", gap: 18 }}>
            <div className="card">
              <h3>Kéo thả tệp .APK để cài đồng loạt lên nhiều máy ({multiSelectedIds.length} máy đang chọn)</h3>
              <div
                className={`apk-dropzone ${apkDragging ? "dragging" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setApkDragging(true);
                }}
                onDragLeave={() => setApkDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setApkDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleBatchApkFile(file, multiSelectedIds.length ? multiSelectedIds : devices.map((d) => d.id));
                }}
                onClick={() => document.getElementById("taki-apk-file-input")?.click()}
              >
                <FolderUp size={36} color="#0a58ca" />
                <div style={{ fontSize: 16, fontWeight: 700, marginTop: 8 }}>
                  {apkUploading ? "Đang cài đặt APK lên các máy đã chọn..." : "Kéo thả tệp .APK vào đây hoặc bấm để chọn tệp"}
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  Hệ thống sẽ cài song song tới: {(multiSelectedIds.length ? multiSelectedIds : devices.map((d) => d.id)).join(", ") || "Chưa có máy"}
                </div>
                <input
                  id="taki-apk-file-input"
                  type="file"
                  accept=".apk"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleBatchApkFile(file, multiSelectedIds.length ? multiSelectedIds : devices.map((d) => d.id));
                    e.target.value = "";
                  }}
                />
              </div>
              {apkBatchResults.length > 0 && (
                <div className="sync-status-strip" style={{ marginTop: 12 }}>
                  {apkBatchResults.map((r) => (
                    <span key={r.deviceId} className={`badge ${r.ok ? "ok" : "err"}`}>
                      {r.name}: {r.message}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <h3>Đồng bộ Ảnh / Video thẳng vào Thư viện Gallery Android (Media Scanner)</h3>
              <div
                className="apk-dropzone"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleBatchMediaFile(file, multiSelectedIds.length ? multiSelectedIds : devices.map((d) => d.id));
                }}
                onClick={() => document.getElementById("taki-media-file-input")?.click()}
              >
                <div style={{ fontSize: 16, fontWeight: 700 }}>
                  {mediaUploading
                    ? "Đang đẩy ảnh/video vào Thư viện Gallery..."
                    : "📷 Kéo thả ảnh (.jpg/.png) hoặc video (.mp4) vào đây để hiện ngay trong Gallery"}
                </div>
                <input
                  id="taki-media-file-input"
                  type="file"
                  accept="image/*,video/*"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleBatchMediaFile(file, multiSelectedIds.length ? multiSelectedIds : devices.map((d) => d.id));
                    e.target.value = "";
                  }}
                />
              </div>
              {mediaBatchResults.length > 0 && (
                <div className="sync-status-strip" style={{ marginTop: 12 }}>
                  {mediaBatchResults.map((r) => (
                    <span key={r.deviceId} className={`badge ${r.ok ? "ok" : "err"}`}>
                      {r.name}: {r.message}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="grid-2">
            <div className="card">
              <h3>Quản lý ứng dụng APK (Máy đích: {selectedDevice?.name || "Chưa chọn"})</h3>
              <div style={{ display: "grid", gap: 12 }}>
                <label className="field-label">
                  Đường dẫn tệp APK trên máy chủ
                  <input className="input mono" value={apkPath} onChange={(e) => setApkPath(e.target.value)} />
                </label>
                <label className="field-label">
                  Tên gói ứng dụng (packageName)
                  <input className="input mono" value={pkgName} onChange={(e) => setPkgName(e.target.value)} />
                </label>
                <div className="row">
                  <button
                    className="btn btn-lg"
                    onClick={() =>
                      runWithFeedback(async () => {
                        const info = await api.inspectApk(apkPath);
                        setApkInspectInfo(info);
                      }, "Đã kiểm tra thông tin & SHA-256 của tệp APK")
                    }
                  >
                    Soi thông tin APK
                  </button>
                  <button
                    className="btn btn-lg btn-primary"
                    disabled={!selectedDevice}
                    onClick={() =>
                      selectedDevice &&
                      runWithFeedback(
                        () => api.appAction(selectedDevice.id, { action: "install", apkPath }),
                        `Đã cài APK lên ${selectedDevice.name}`,
                      )
                    }
                  >
                    Cài APK
                  </button>
                  <button
                    className="btn btn-lg btn-success"
                    disabled={!selectedDevice}
                    onClick={() =>
                      selectedDevice &&
                      runWithFeedback(
                        () => api.appAction(selectedDevice.id, { action: "launch", packageName: pkgName }),
                        `Đã mở ${pkgName} trên ${selectedDevice.name}`,
                      )
                    }
                  >
                    Mở ứng dụng
                  </button>
                  <button
                    className="btn btn-lg btn-danger"
                    disabled={!selectedDevice}
                    onClick={() => {
                      if (!selectedDevice) return;
                      if (!window.confirm(`Xác nhận gỡ '${pkgName}' cùng toàn bộ dữ liệu trên ${selectedDevice.name}?`)) return;
                      void runWithFeedback(
                        () =>
                          api.appAction(selectedDevice.id, {
                            action: "uninstall",
                            packageName: pkgName,
                            confirmDataLoss: true,
                          }),
                        `Đã gỡ ${pkgName} khỏi ${selectedDevice.name}`,
                      );
                    }}
                  >
                    Gỡ ứng dụng
                  </button>
                </div>
                {apkInspectInfo && (
                  <div className="alert info mono" style={{ fontSize: 12.5 }}>
                    APK: {apkInspectInfo.fileName} • {apkInspectInfo.sizeMb} MB • SHA-256: {apkInspectInfo.sha256.slice(0, 20)}…
                  </div>
                )}
              </div>
            </div>

            <div className="card">
              <h3>Truyền tệp & Đồng bộ Clipboard chủ động</h3>
              <div style={{ display: "grid", gap: 12 }}>
                <label className="field-label">
                  Tệp cục bộ (máy chủ)
                  <input className="input mono" value={fileLocalPath} onChange={(e) => setFileLocalPath(e.target.value)} />
                </label>
                <label className="field-label">
                  Đường dẫn trên Android (/sdcard/Download/ hoặc /data/local/tmp/taki/)
                  <input className="input mono" value={fileRemotePath} onChange={(e) => setFileRemotePath(e.target.value)} />
                </label>
                <div className="row">
                  <button
                    className="btn btn-lg btn-primary"
                    disabled={!selectedDevice}
                    onClick={() =>
                      selectedDevice &&
                      runWithFeedback(
                        () =>
                          api.transferFile(selectedDevice.id, {
                            direction: "push",
                            localPath: fileLocalPath,
                            remotePath: fileRemotePath,
                          }),
                        `Đã tải tệp lên ${selectedDevice.name}`,
                      )
                    }
                  >
                    Tải lên máy ảo
                  </button>
                  <button
                    className="btn btn-lg"
                    disabled={!selectedDevice}
                    onClick={() =>
                      selectedDevice &&
                      runWithFeedback(
                        () =>
                          api.transferFile(selectedDevice.id, {
                            direction: "pull",
                            localPath: fileLocalPath,
                            remotePath: fileRemotePath,
                          }),
                        `Đã tải tệp xuống từ ${selectedDevice.name}`,
                      )
                    }
                  >
                    Tải xuống máy chủ
                  </button>
                </div>
                <div className="row" style={{ marginTop: 6 }}>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    value={clipboardText}
                    onChange={(e) => setClipboardText(e.target.value)}
                    placeholder="Nội dung đồng bộ Clipboard..."
                  />
                  <button
                    className="btn btn-lg btn-warn"
                    disabled={!selectedDevice}
                    onClick={() =>
                      selectedDevice &&
                      runWithFeedback(
                        () => api.syncClipboard(selectedDevice.id, clipboardText),
                        `Đã đồng bộ Clipboard tới ${selectedDevice.name}`,
                      )
                    }
                  >
                    Đồng bộ Clipboard
                  </button>
                </div>
              </div>
            </div>
            </div>

            {/* Live App Manager & Android File Explorer */}
            <div className="grid-2">
              <div className="card">
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
                  <h3>Trình quản lý Ứng dụng thật ({installedPackages.length})</h3>
                  <button
                    className="btn btn-primary"
                    disabled={!selectedDevice}
                    onClick={() =>
                      selectedDevice &&
                      runWithFeedback(async () => {
                        const res = await api.listPackages(selectedDevice.id);
                        setInstalledPackages(res.packages);
                      }, `Đã quét danh sách app đã cài trên ${selectedDevice.name}`)
                    }
                  >
                    Quét app trên {selectedDevice?.name || "..."}
                  </button>
                </div>
                {installedPackages.length === 0 ? (
                  <p className="muted">Bấm “Quét app” để liệt kê các ứng dụng bên thứ 3 đã cài trên máy đang chọn.</p>
                ) : (
                  <div style={{ maxHeight: 260, overflowY: "auto" }}>
                    <table className="table">
                      <tbody>
                        {installedPackages.map((pkg) => (
                          <tr key={pkg}>
                            <td className="mono">{pkg}</td>
                            <td className="row">
                              <button
                                className="btn btn-success"
                                style={{ minHeight: 34, padding: "4px 10px", fontSize: 12.5 }}
                                onClick={() =>
                                  selectedDevice &&
                                  runWithFeedback(() => api.deviceCommand(selectedDevice.id, "open_app", pkg).then(() => {}), `Đã mở ${pkg}`)
                                }
                              >
                                Mở
                              </button>
                              <button
                                className="btn"
                                style={{ minHeight: 34, padding: "4px 10px", fontSize: 12.5 }}
                                onClick={() =>
                                  selectedDevice &&
                                  runWithFeedback(() => api.deviceCommand(selectedDevice.id, "force_stop", pkg).then(() => {}), `Đã dừng ${pkg}`)
                                }
                              >
                                Dừng
                              </button>
                              <button
                                className="btn btn-warn"
                                style={{ minHeight: 34, padding: "4px 10px", fontSize: 12.5 }}
                                onClick={() =>
                                  selectedDevice &&
                                  runWithFeedback(() => api.deviceCommand(selectedDevice.id, "clear_app", pkg).then(() => {}), `Đã xóa dữ liệu ${pkg}`)
                                }
                              >
                                Xóa data
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="card">
                <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
                  <h3>Trình duyệt tệp Android</h3>
                  <div className="row">
                    <select
                      className="select"
                      style={{ width: 200 }}
                      value={explorerDir}
                      onChange={(e) => setExplorerDir(e.target.value)}
                    >
                      <option value="/sdcard/Download">/sdcard/Download</option>
                      <option value="/sdcard/Pictures/TAKI">/sdcard/Pictures/TAKI</option>
                      <option value="/data/local/tmp/taki">/data/local/tmp/taki</option>
                    </select>
                    <button
                      className="btn btn-primary"
                      disabled={!selectedDevice}
                      onClick={() =>
                        selectedDevice &&
                        runWithFeedback(async () => {
                          const res = await api.listDeviceFiles(selectedDevice.id, explorerDir);
                          setExplorerEntries(res.entries);
                        }, `Đã tải danh sách tệp trong ${explorerDir}`)
                      }
                    >
                      Tải thư mục
                    </button>
                  </div>
                </div>
                {explorerEntries.length === 0 ? (
                  <p className="muted">Bấm “Tải thư mục” để xem tệp trong {explorerDir}.</p>
                ) : (
                  <div style={{ maxHeight: 260, overflowY: "auto" }}>
                    <table className="table">
                      <tbody>
                        {explorerEntries.map((ent) => (
                          <tr key={ent.fullPath}>
                            <td className="mono">{ent.isDir ? `📁 ${ent.name}` : `📄 ${ent.name}`}</td>
                            <td className="muted mono">{ent.size} B</td>
                            <td>
                              {!ent.isDir && selectedDevice && (
                                <button
                                  className="btn btn-danger"
                                  style={{ minHeight: 34, padding: "4px 10px", fontSize: 12.5 }}
                                  onClick={() =>
                                    runWithFeedback(async () => {
                                      await api.deleteDeviceFile(selectedDevice.id, ent.fullPath);
                                      const res = await api.listDeviceFiles(selectedDevice.id, explorerDir);
                                      setExplorerEntries(res.entries);
                                    }, `Đã xóa ${ent.name}`)
                                  }
                                >
                                  Xóa
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 08 SAO LƯU */}
        {screen === "snapshots" && (
          <div className="card">
            <h3>Bản lưu (Snapshot) có mã kiểm tra SHA-256</h3>
            <div className="row" style={{ marginBottom: 16 }}>
              <input className="input" style={{ maxWidth: 280 }} value={snapName} onChange={(e) => setSnapName(e.target.value)} />
              <button
                className="btn btn-lg btn-primary"
                disabled={!selectedDevice}
                onClick={() =>
                  selectedDevice &&
                  runWithFeedback(
                    () => api.createSnapshot(selectedDevice.id, snapName),
                    `Đã tạo bản lưu '${snapName}' cho ${selectedDevice.name}`,
                  )
                }
              >
                <Archive size={18} /> Tạo bản lưu cho {selectedDevice?.name || "..."}
              </button>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Tên bản lưu</th>
                  <th>Máy nguồn</th>
                  <th>Ảnh hệ thống</th>
                  <th>SHA-256</th>
                  <th>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.name}</strong></td>
                    <td className="mono">{s.deviceId}</td>
                    <td className="mono">{s.systemImageVersion}</td>
                    <td className="mono">{s.checksum.slice(0, 14)}…</td>
                    <td className="row">
                      <button
                        className="btn btn-primary"
                        onClick={() =>
                          runWithFeedback(
                            () => api.restoreSnapshot(s.id, s.deviceId),
                            `Đã phục hồi bản lưu '${s.name}' (có tự sao lưu dự phòng)`,
                          )
                        }
                      >
                        Phục hồi
                      </button>
                      <button
                        className="btn btn-danger"
                        onClick={() => runWithFeedback(() => api.deleteSnapshot(s.id), "Đã xóa bản lưu")}
                      >
                        Xóa
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* 09 KỊCH BẢN */}
        {screen === "scripts" && (
          <div style={{ display: "grid", gap: 18 }}>
            <div className="card">
              <h3>Soạn kịch bản kiểm thử tự động</h3>
              <div className="row" style={{ marginBottom: 14 }}>
                <input
                  className="input"
                  style={{ maxWidth: 340 }}
                  value={scriptName}
                  onChange={(e) => setScriptName(e.target.value)}
                  placeholder="Tên kịch bản..."
                />
                <button
                  className="btn btn-lg"
                  onClick={() => setScriptSteps((prev) => [...prev, { op: "tap", target: "increment" }])}
                >
                  + Thêm bước
                </button>
                <button
                  className="btn btn-lg btn-primary"
                  disabled={!selectedDevice}
                  onClick={() =>
                    selectedDevice &&
                    runWithFeedback(
                      () =>
                        api.createRun(scriptName, {
                          deviceId: selectedDevice.id,
                          maxSteps: Math.max(scriptSteps.length + 2, 12),
                          timeoutSec: 90,
                          allowedPackages: ["vn.taki.sampleapp"],
                          steps: scriptSteps,
                        }),
                      `Đã gửi kịch bản '${scriptName}' cho ${selectedDevice.name}`,
                    )
                  }
                >
                  <Play size={18} /> Chạy trên {selectedDevice?.name || "..."}
                </button>
              </div>
              <table className="table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Thao tác (op)</th>
                    <th>Đích (target)</th>
                    <th>Giá trị (value)</th>
                    <th>Xóa</th>
                  </tr>
                </thead>
                <tbody>
                  {scriptSteps.map((st, idx) => (
                    <tr key={idx}>
                      <td><strong>{idx + 1}</strong></td>
                      <td>
                        <select
                          className="select"
                          value={st.op}
                          onChange={(e) =>
                            setScriptSteps((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, op: e.target.value } : item)),
                            )
                          }
                        >
                          {["launchApp", "relaunchApp", "assertText", "assertNotEmpty", "tap", "inputText", "wait", "pressKey"].map(
                            (op) => (
                              <option key={op} value={op}>{op}</option>
                            ),
                          )}
                        </select>
                      </td>
                      <td>
                        <input
                          className="input mono"
                          value={st.target || ""}
                          onChange={(e) =>
                            setScriptSteps((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, target: e.target.value } : item)),
                            )
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          value={st.value || ""}
                          onChange={(e) =>
                            setScriptSteps((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                            )
                          }
                        />
                      </td>
                      <td>
                        <button className="btn btn-danger" onClick={() => setScriptSteps((prev) => prev.filter((_, i) => i !== idx))}>
                          Xóa
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <h3>Danh sách tác vụ đã chạy ({jobs.length})</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>Mã tác vụ</th>
                    <th>Máy</th>
                    <th>Loại</th>
                    <th>Trạng thái</th>
                    <th>Lỗi</th>
                    <th>Hành động</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((j) => (
                    <tr key={j.id}>
                      <td className="mono">{j.id}</td>
                      <td className="mono">{j.deviceId || "-"}</td>
                      <td className="mono">{j.type}</td>
                      <td><StatusBadge state={j.state} /></td>
                      <td className="muted">{j.error || "-"}</td>
                      <td>
                        {(j.state === "queued" || j.state === "running") && (
                          <button
                            className="btn btn-danger"
                            onClick={() => runWithFeedback(() => api.cancelJob(j.id), `Đã hủy tác vụ ${j.id}`)}
                          >
                            Dừng ngay
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 10 TRỢ LÝ AI */}
        {screen === "ai" && (
          <div className="card">
            <h3>Trợ lý AI tiếng Việt (Mặc định tắt AI từ xa • Duyệt kế hoạch trước khi chạy)</h3>
            <textarea
              className="textarea"
              rows={3}
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
            />
            <div className="row" style={{ marginTop: 14 }}>
              <button
                className="btn btn-lg btn-primary"
                onClick={() =>
                  runWithFeedback(async () => {
                    const res = await api.buildAiPlan(aiPrompt);
                    setAiProposal(res);
                  }, "Đã lập kế hoạch kiểm thử có cấu trúc — vui lòng duyệt trước khi chạy")
                }
              >
                <Bot size={20} /> Lập kế hoạch & Xem dữ liệu gửi
              </button>
              {aiProposal && (
                <button
                  className="btn btn-lg btn-success"
                  onClick={() =>
                    runWithFeedback(
                      () => api.createRun("AI Plan Run", aiProposal.plan),
                      "Đã duyệt và đưa kế hoạch vào hàng đợi chạy",
                    )
                  }
                >
                  <Play size={20} /> Duyệt & Chạy kế hoạch
                </button>
              )}
            </div>
            {aiProposal && (
              <div style={{ marginTop: 16 }}>
                <div className="alert info">{aiProposal.warnings.join(" ")}</div>
                <pre className="card mono" style={{ overflowX: "auto", marginTop: 12, background: "#f8fafc" }}>
                  {JSON.stringify(aiProposal.plan, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* 11 BÁO CÁO */}
        {screen === "reports" && (
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 14 }}>
              <h3>Nhật ký kiểm toán & Báo cáo (đã che bí mật)</h3>
              <button
                className="btn btn-lg btn-primary"
                onClick={async () => {
                  const csv = await api.listAudit("csv");
                  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = "taki-audit-report.csv";
                  a.click();
                }}
              >
                Xuất CSV đã che bí mật
              </button>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Thời điểm (UTC)</th>
                  <th>Tác nhân</th>
                  <th>Hành động</th>
                  <th>Đối tượng</th>
                  <th>Kết quả</th>
                  <th>RequestId</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.slice(0, 30).map((a) => (
                  <tr key={a.id}>
                    <td className="mono">{a.createdAt}</td>
                    <td>{a.actor}</td>
                    <td className="mono">{a.action}</td>
                    <td className="mono">{a.target}</td>
                    <td><StatusBadge state={a.outcome} /></td>
                    <td className="mono">{a.requestId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* 12 MÁY CHỦ */}
        {screen === "workers" && (
          <div className="card">
            <h3>Cụm máy chủ Worker ({workers.length})</h3>
            {workers.length === 0 ? (
              <p className="muted">Chưa có worker nào đăng ký. Chạy `pnpm dev:worker` trên Mac hoặc Linux.</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>Worker ID</th>
                    <th>Nền tảng</th>
                    <th>Trạng thái</th>
                    <th>CPU / RAM trống</th>
                    <th>Giới hạn máy</th>
                    <th>Điều khiển</th>
                  </tr>
                </thead>
                <tbody>
                  {workers.map((w) => (
                    <tr key={w.id}>
                      <td className="mono">{w.id}</td>
                      <td className="mono">{w.platform}</td>
                      <td><StatusBadge state={w.draining ? "DEGRADED" : w.status} /></td>
                      <td>{w.cpuCores} core • {w.ramAvailableMb} / {w.ramTotalMb} MB</td>
                      <td>{w.maxDevices}</td>
                      <td>
                        <button
                          className={`btn ${w.draining ? "btn-success" : "btn-warn"}`}
                          onClick={() =>
                            runWithFeedback(
                              () => api.drainWorker(w.id, !w.draining),
                              w.draining ? "Đã mở nhận máy mới" : "Đã tạm ngừng nhận máy mới",
                            )
                          }
                        >
                          {w.draining ? "Mở lại nhận máy" : "Tạm ngừng nhận máy"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* 01 THIẾT LẬP */}
        {screen === "setup" && (
          <div style={{ display: "grid", gap: 18 }}>
            <div className="card">
              <h3>Kiểm tra môi trường Android SDK, Deep Inspector &amp; BYO-SDK 1-chạm</h3>
              <div className="row" style={{ marginBottom: 14 }}>
                <input
                  className="input"
                  style={{ maxWidth: 420 }}
                  placeholder="Đường dẫn ANDROID_HOME tùy chọn (vd: ~/Library/Android/sdk)"
                  value={sdkOverride}
                  onChange={(e) => setSdkOverride(e.target.value)}
                />
                <button className="btn btn-lg btn-primary" onClick={refreshAll}>
                  Quét lại môi trường
                </button>
                <button
                  className="btn btn-lg btn-warn"
                  onClick={() =>
                    runWithFeedback(async () => {
                      const diag = await api.getDeepDiagnostics();
                      setDeepDiag(diag);
                    }, "Đã chạy Deep Environment Inspector (~30 hạng mục)")
                  }
                >
                  Chạy Deep Inspector
                </button>
                <a className="btn" href={`${api.baseUrl}/environment/diagnostics?format=html`} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                  Xuất HTML
                </a>
                <a className="btn" href={`${api.baseUrl}/environment/diagnostics?format=csv`} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                  Xuất CSV
                </a>
              </div>

              <div className="row" style={{ marginBottom: 14, paddingTop: 10, borderTop: "1px dashed var(--border)" }}>
                <strong>Thư mục lưu dữ liệu AVD (có thể chọn ổ SSD ngoài):</strong>
                <input
                  className="input mono"
                  style={{ maxWidth: 400 }}
                  value={avdStorageDir}
                  onChange={(e) => setAvdStorageDir(e.target.value)}
                />
                <button
                  className="btn btn-primary"
                  onClick={() =>
                    runWithFeedback(() => api.saveSettings(avdStorageDir), `Đã lưu thư mục AVD: ${avdStorageDir}`)
                  }
                >
                  Lưu đường dẫn AVD
                </button>
              </div>

              <div className="row" style={{ marginBottom: 14, paddingTop: 10, borderTop: "1px dashed var(--border)" }}>
                <label className="row" style={{ cursor: "pointer", fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={acceptGoogleSdkLic}
                    onChange={(e) => setAcceptGoogleSdkLic(e.target.checked)}
                  />
                  Tôi đồng ý điều khoản Android SDK của Google (BYO-SDK)
                </label>
                <button
                  className="btn btn-success"
                  disabled={!acceptGoogleSdkLic}
                  onClick={() =>
                    runWithFeedback(async () => {
                      const res = await api.installSdkPlan(true, false);
                      setSdkInstallResult(res);
                    }, "Đã tạo kế hoạch cài đặt BYO-SDK")
                  }
                >
                  Tạo lệnh cài SDK 1-chạm
                </button>
              </div>
              {sdkInstallResult && (
                <pre className="card mono" style={{ background: "#f8fafc", overflowX: "auto", marginBottom: 12 }}>
                  {sdkInstallResult.alreadyReady
                    ? "Máy chủ đã cài đủ Android SDK & ảnh ARM64!"
                    : sdkInstallResult.recommendedCommands.join("\n")}
                </pre>
              )}

              {deepDiag && (
                <div className="alert info" style={{ marginBottom: 12 }}>
                  <span>
                    Deep Inspector ({deepDiag.summary.total} mục): <strong>{deepDiag.summary.pass} Đạt</strong> •{" "}
                    <strong>{deepDiag.summary.warn} Cảnh báo</strong> • <strong>{deepDiag.summary.fail} Lỗi</strong>
                  </span>
                </div>
              )}

              {envReport ? (
                <>
                  <div className="row" style={{ marginBottom: 14 }}>
                    <StatusBadge state={envReport.readyForMacAvd ? "READY" : "ERROR"} />
                    <span className="muted">
                      Hệ điều hành: {envReport.platform} ({envReport.arch}) • RAM: {envReport.totalMemoryGb} GB • Ổ trống:{" "}
                      {envReport.freeDiskGb ?? "?"} GB
                    </span>
                  </div>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Công cụ</th>
                        <th>Trạng thái</th>
                        <th>Đường dẫn / Phiên bản</th>
                        <th>Hướng dẫn khắc phục</th>
                      </tr>
                    </thead>
                    <tbody>
                      {envReport.tools.map((t: any) => (
                        <tr key={t.name}>
                          <td className="mono">{t.name}</td>
                          <td><StatusBadge state={t.found ? "ok" : "ERROR"} /></td>
                          <td className="mono">{t.found ? `${t.path} (${t.version || "ok"})` : "Chưa cài"}</td>
                          <td>{t.found ? "Đạt yêu cầu" : t.remediation}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              ) : (
                <p className="muted">Đang quét môi trường...</p>
              )}
            </div>

            <div className="grid-2">
              <div className="card">
                <h3>Kiểm tra cập nhật (xác minh SHA-256)</h3>
                <button
                  className="btn btn-primary"
                  onClick={() =>
                    runWithFeedback(async () => {
                      const u = await api.checkUpdate();
                      setUpdateInfo(u);
                    }, "Đã kiểm tra phiên bản mới nhất")
                  }
                >
                  Kiểm tra cập nhật ngay
                </button>
                {updateInfo && (
                  <p className="muted mono" style={{ marginTop: 10 }}>
                    Phiên bản hiện tại: {updateInfo.currentVersion} • Mới nhất: {updateInfo.latestVersion} •{" "}
                    {updateInfo.upToDate ? "Đã là bản mới nhất (SHA-256 OK)" : "Có bản cập nhật mới"}
                  </p>
                )}
              </div>

              <div className="card">
                <h3>Bản quyền theo máy (HWID + 72h offline grace)</h3>
                {licenseInfo && (
                  <p className="muted mono">
                    HWID: <strong>{licenseInfo.hwid}</strong> • Gói: {licenseInfo.tier} •{" "}
                    {licenseInfo.maskedKey ? `Key: ${licenseInfo.maskedKey}` : "Chưa kích hoạt key Pro"}
                  </p>
                )}
                <div className="row">
                  <input
                    className="input mono"
                    style={{ flex: 1 }}
                    placeholder="TAKI-XXXX-XXXX-XXXX"
                    value={licenseInput}
                    onChange={(e) => setLicenseInput(e.target.value)}
                  />
                  <button
                    className="btn btn-success"
                    onClick={() =>
                      runWithFeedback(
                        () => api.activateLicense(licenseInput).then(() => {}),
                        "Đã kích hoạt bản quyền thành công (ân hạn offline 72 giờ)",
                      )
                    }
                  >
                    Kích hoạt
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* HƯỚNG DẪN SỬ DỤNG */}
        {screen === "guide" && (
          <div style={{ display: "grid", gap: 18 }}>
            <div className="card">
              <h3>Bắt đầu nhanh trong 4 bước (từ máy sạch)</h3>
              <div className="grid-4">
                <div className="card" style={{ background: "#f8fafc" }}>
                  <div className="badge ok" style={{ marginBottom: 8 }}>Bước 1</div>
                  <strong>Kiểm tra môi trường</strong>
                  <p className="muted">
                    Mở mục <strong>01 Thiết lập SDK</strong> hoặc chạy <code className="mono">pnpm run doctor</code> để xác nhận <code>adb</code>, <code>emulator</code>, <code>scrcpy</code>, <code>gost</code> đã sẵn sàng.
                  </p>
                  <button className="btn btn-primary" onClick={() => setScreen("setup")}>
                    Mở 01 Thiết lập SDK
                  </button>
                </div>

                <div className="card" style={{ background: "#f8fafc" }}>
                  <div className="badge ok" style={{ marginBottom: 8 }}>Bước 2</div>
                  <strong>Tạo máy ảo hoặc ghép máy thật</strong>
                  <p className="muted">
                    Bấm <strong>Tạo nhanh TAKI-01 &amp; TAKI-02</strong>, tạo 4 máy, hoặc bấm <strong>Quét máy Android thật (USB)</strong> / <strong>Ghép máy Wi-Fi</strong>.
                  </p>
                  <button className="btn btn-success" onClick={() => setScreen("overview")}>
                    Mở 02 Tổng quan
                  </button>
                </div>

                <div className="card" style={{ background: "#f8fafc" }}>
                  <div className="badge ok" style={{ marginBottom: 8 }}>Bước 3</div>
                  <strong>Gắn Proxy độc lập &amp; Đo mạng</strong>
                  <p className="muted">
                    Tạo hồ sơ proxy HTTP/HTTPS/SOCKS5 (mật khẩu lưu Keychain) và bấm <strong>Đo mạng</strong> để xác minh IP từng máy không lẫn nhau.
                  </p>
                  <button className="btn btn-warn" onClick={() => setScreen("network")}>
                    Mở 06 Mạng &amp; Proxy
                  </button>
                </div>

                <div className="card" style={{ background: "#f8fafc" }}>
                  <div className="badge ok" style={{ marginBottom: 8 }}>Bước 4</div>
                  <strong>Điều khiển đồng bộ nhiều máy</strong>
                  <p className="muted">
                    Vào <strong>Điều khiển nhiều máy</strong>, bấm <strong>Giữ quyền tất cả</strong> rồi chạm, vuốt, cuộn chuột hoặc gửi chữ đồng loạt trên luồng hình ảnh trực tiếp.
                  </p>
                  <button className="btn btn-primary" onClick={() => setScreen("multicontrol")}>
                    Mở Điều khiển nhiều máy
                  </button>
                </div>
              </div>
            </div>

            <div className="grid-2">
              <div className="card">
                <h3>Thao tác chuột &amp; bàn phím như cầm máy thật</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Thao tác trên máy tính</th>
                      <th>Hành động trên Android</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><strong>Click ngắn</strong> lên khung màn hình</td>
                      <td>Chạm (Tap) đúng tọa độ chuẩn hóa [0..1]</td>
                    </tr>
                    <tr>
                      <td><strong>Giữ chuột ≥ 0.5 giây</strong></td>
                      <td>Giữ lâu (Long-Press) mở menu ngữ cảnh / kéo icon</td>
                    </tr>
                    <tr>
                      <td><strong>Kéo chuột (≥ 18px)</strong></td>
                      <td>Vuốt (Swipe) theo hướng kéo trên mọi máy đang đồng bộ</td>
                    </tr>
                    <tr>
                      <td><strong>Cuộn con lăn chuột (Wheel)</strong></td>
                      <td>Cuộn trang lên/xuống mượt trực tiếp trên màn hình</td>
                    </tr>
                    <tr>
                      <td><strong>Bật ⌨️ Bàn phím trực tiếp</strong> (Màn hình 05)</td>
                      <td>Gõ chữ, <code>Enter</code>, <code>Backspace</code>, <code>Esc</code> (Back) và phím mũi tên trực tiếp</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="card">
                <h3>Hướng dẫn ghép điện thoại Android thật (USB &amp; Wi-Fi)</h3>
                <ol style={{ paddingLeft: 20, margin: "8px 0 14px", display: "grid", gap: 8 }}>
                  <li>Trên điện thoại Android thật, vào <strong>Cài đặt → Giới thiệu điện thoại</strong>, chạm 7 lần vào <strong>Số bản dựng (Build number)</strong> để bật Tùy chọn nhà phát triển.</li>
                  <li>Bật <strong>Gỡ lỗi USB (USB Debugging)</strong> nếu cắm cáp, hoặc bật <strong>Gỡ lỗi không dây (Wireless Debugging)</strong> nếu dùng Wi-Fi cùng mạng LAN.</li>
                  <li>
                    <strong>Cách USB:</strong> Cắm cáp vào máy Mac, bấm <strong>Cho phép</strong> trên điện thoại rồi bấm nút <strong>Quét máy Android thật (USB)</strong> ở 02 Tổng quan.
                  </li>
                  <li>
                    <strong>Cách Wi-Fi:</strong> Xem địa chỉ <code className="mono">IP:Port</code> trên điện thoại, nhập vào ô <strong>Ghép máy Wi-Fi</strong> rồi bấm <strong>📶 Ghép máy Wi-Fi</strong>.
                  </li>
                </ol>
                <div className="alert info">
                  Bảo mật mặc định: Control Plane chỉ mở trên 127.0.0.1, mật khẩu proxy lưu Keychain/AES-256-GCM và Trợ lý AI từ xa mặc định TẮT.
                </div>
              </div>
            </div>

            <div className="card">
              <h3>Cài APK hàng loạt, Đẩy ảnh vào Gallery &amp; Mô phỏng QA</h3>
              <div className="grid-2">
                <div>
                  <p className="muted">
                    • <strong>Kéo-thả APK &amp; Ảnh/Video:</strong> Vào mục <strong>07 Ứng dụng &amp; Tệp</strong> để kéo thả tệp <code>.apk</code> cài đồng loạt hoặc ảnh/video (<code>.jpg/.png/.mp4</code>) hiện ngay trong Thư viện Ảnh Android.
                  </p>
                  <p className="muted">
                    • <strong>Ghi hình MP4 &amp; scrcpy 60 FPS:</strong> Tại <strong>05 Điều khiển 1 máy</strong> có nút <code>⏺ Ghi hình MP4 (5s)</code> tải video bug repro và nút <code>📺 Mở scrcpy 60 FPS</code>.
                  </p>
                </div>
                <div>
                  <p className="muted">
                    • <strong>Mô phỏng môi trường QA:</strong> Đổi GPS (Hà Nội / TP.HCM / Đà Nẵng / Singapore), mạng (Wi-Fi / 4G / 3G / 2G), pin, xoay màn hình, lắc máy, cảm biến ánh sáng/tiệm cận, vân tay #1, cuộc gọi đến &amp; SMS OTP.
                  </p>
                  <div className="row" style={{ marginTop: 10 }}>
                    <button className="btn btn-primary" onClick={() => setScreen("apps")}>
                      Mở 07 Ứng dụng &amp; Tệp
                    </button>
                    <button className="btn" onClick={() => setScreen("control")}>
                      Mở 05 Điều khiển 1 máy
                    </button>
                    <button className="btn" onClick={() => setScreen("ai")}>
                      Mở 10 Trợ lý AI
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
