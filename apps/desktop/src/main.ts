import { app, BrowserWindow, ipcMain } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

let mainWindow: BrowserWindow | null = null;
let controlProc: ChildProcess | null = null;
let workerProc: ChildProcess | null = null;

const CONTROL_URL = process.env.TAKI_CONTROL_URL || "http://127.0.0.1:4010";
const WEB_DEV_URL = process.env.TAKI_WEB_URL || "http://127.0.0.1:5173";

function startLocalServices() {
  const repoRoot = path.resolve(__dirname, "../../..");
  if (!controlProc) {
    controlProc = spawn("pnpm", ["--filter", "@taki/control", "start"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: { ...process.env, TAKI_CONTROL_HOST: "127.0.0.1" },
    });
  }
  if (!workerProc) {
    workerProc = spawn("pnpm", ["--filter", "@taki/worker", "start"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: { ...process.env, TAKI_WORKER_HOST: "127.0.0.1", TAKI_CONTROL_URL: CONTROL_URL },
    });
  }
}

function stopLocalServices() {
  if (workerProc && !workerProc.killed) {
    workerProc.kill("SIGTERM");
    workerProc = null;
  }
  if (controlProc && !controlProc.killed) {
    controlProc.kill("SIGTERM");
    controlProc = null;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: "TAKI Virtual Phone",
    backgroundColor: "#f5f7fb",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const webDist = path.resolve(__dirname, "../../web/dist/index.html");
  if (process.env.NODE_ENV === "development") {
    void mainWindow.loadURL(WEB_DEV_URL);
  } else {
    void mainWindow.loadFile(webDist).catch(() => mainWindow?.loadURL(WEB_DEV_URL));
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

ipcMain.handle("taki:get-app-info", () => ({
  version: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  controlUrl: CONTROL_URL,
}));

ipcMain.handle("taki:open-docs", () => true);

ipcMain.handle("taki:restart-services", () => {
  stopLocalServices();
  startLocalServices();
  return { ok: true };
});

app.whenReady().then(() => {
  if (process.env.TAKI_DISABLE_AUTO_SERVICES !== "true") {
    startLocalServices();
  }
  createWindow();
});

app.on("before-quit", () => {
  stopLocalServices();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
