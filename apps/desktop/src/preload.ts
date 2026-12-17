import { contextBridge, ipcRenderer } from "electron";

/**
 * Danh sách hàm cho phép (allowlist) truyền qua preload (Mục 04).
 * Không cấp trực tiếp Node/fs/child_process cho giao diện React.
 */
const ALLOWED_API = {
  getAppInfo: (): Promise<{ version: string; platform: string; arch: string; controlUrl: string }> =>
    ipcRenderer.invoke("taki:get-app-info"),
  openExternalDocs: (section: string): Promise<boolean> =>
    ipcRenderer.invoke("taki:open-docs", section),
  restartLocalServices: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("taki:restart-services"),
};

contextBridge.exposeInMainWorld("takiDesktop", ALLOWED_API);
