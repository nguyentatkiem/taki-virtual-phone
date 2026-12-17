import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ToolProbe {
  name: string;
  found: boolean;
  path: string | null;
  version: string | null;
  remediation: string;
}

export interface EnvironmentReport {
  checkedAt: string;
  platform: NodeJS.Platform;
  arch: string;
  totalMemoryGb: number;
  freeDiskGb: number | null;
  androidSdkRoot: string | null;
  systemImages: string[];
  avds: string[];
  accelCheck: { ok: boolean; output: string };
  tools: ToolProbe[];
  readyForMacAvd: boolean;
}

/**
 * Tìm đường dẫn SDK Android theo biến môi trường và vị trí mặc định trên macOS / Linux (Mục 06).
 */
export function resolveAndroidSdkRoot(overridePath?: string): string | null {
  const candidates = [
    overridePath,
    process.env.ANDROID_SDK_ROOT,
    process.env.ANDROID_HOME,
    path.join(os.homedir(), "Library", "Android", "sdk"),
    path.join(os.homedir(), "Android", "Sdk"),
    "/opt/homebrew/share/android-commandlinetools",
  ].filter((p): p is string => Boolean(p && p.trim().length > 0));

  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return null;
}

async function resolveBinary(name: string, extraPaths: string[] = []): Promise<string | null> {
  for (const p of extraPaths) {
    if (p && fs.existsSync(p)) {
      return p;
    }
  }
  try {
    const { stdout } = await execFileAsync("which", [name], { timeout: 3000 });
    const resolved = stdout.trim().split("\n")[0];
    return resolved || null;
  } catch {
    return null;
  }
}

async function getVersion(binPath: string, args: string[]): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binPath, args, { timeout: 5000 });
    const text = (stdout || stderr).trim();
    return text.split("\n")[0]?.slice(0, 140) || null;
  } catch {
    return null;
  }
}

export async function probeEnvironment(sdkOverride?: string): Promise<EnvironmentReport> {
  const sdkRoot = resolveAndroidSdkRoot(sdkOverride);
  const sdkExtra = (rel: string) => (sdkRoot ? [path.join(sdkRoot, rel)] : []);

  const toolSpecs: Array<{
    name: string;
    extra: string[];
    versionArgs: string[];
    remediation: string;
  }> = [
    {
      name: "adb",
      extra: sdkExtra("platform-tools/adb"),
      versionArgs: ["version"],
      remediation: "Cài Android Platform-Tools qua Android Studio SDK Manager hoặc `brew install --cask android-platform-tools`.",
    },
    {
      name: "emulator",
      extra: sdkExtra("emulator/emulator"),
      versionArgs: ["-version"],
      remediation: "Cài Android Emulator qua Android Studio SDK Manager và xuất ANDROID_HOME=$HOME/Library/Android/sdk.",
    },
    {
      name: "avdmanager",
      extra: [
        ...sdkExtra("cmdline-tools/latest/bin/avdmanager"),
        ...sdkExtra("cmdline-tools/bin/avdmanager"),
      ],
      versionArgs: ["--version"],
      remediation: "Cài Android SDK Command-line Tools (latest) qua SDK Manager hoặc `brew install --cask android-commandlinetools`.",
    },
    {
      name: "scrcpy",
      extra: [process.env.TAKI_SCRCPY_PATH || ""].filter(Boolean),
      versionArgs: ["--version"],
      remediation: "Cài scrcpy bằng `brew install scrcpy` (macOS) hoặc `apt install scrcpy` (Linux).",
    },
    {
      name: "gost",
      extra: [process.env.TAKI_GOST_PATH || ""].filter(Boolean),
      versionArgs: ["-V"],
      remediation: "Tùy chọn cho SOCKS5/xác thực: cài GOST v3 bằng `brew install gost`.",
    },
    {
      name: "appium",
      extra: [],
      versionArgs: ["--version"],
      remediation: "Tùy chọn cho kiểm thử tự động Mục 10: `npm i -g appium && appium driver install uiautomator2`.",
    },
  ];

  const tools: ToolProbe[] = [];
  for (const spec of toolSpecs) {
    const binPath = await resolveBinary(spec.name, spec.extra);
    const version = binPath ? await getVersion(binPath, spec.versionArgs) : null;
    tools.push({
      name: spec.name,
      found: Boolean(binPath),
      path: binPath,
      version,
      remediation: spec.remediation,
    });
  }

  // Kiểm tra system images ARM64 / x86_64
  const systemImages: string[] = [];
  if (sdkRoot) {
    const sysImgRoot = path.join(sdkRoot, "system-images");
    if (fs.existsSync(sysImgRoot)) {
      for (const api of fs.readdirSync(sysImgRoot)) {
        const apiDir = path.join(sysImgRoot, api);
        if (!fs.statSync(apiDir).isDirectory()) continue;
        for (const tag of fs.readdirSync(apiDir)) {
          const tagDir = path.join(apiDir, tag);
          if (!fs.statSync(tagDir).isDirectory()) continue;
          for (const abi of fs.readdirSync(tagDir)) {
            systemImages.push(`system-images;${api};${tag};${abi}`);
          }
        }
      }
    }
  }

  const emulatorTool = tools.find((t) => t.name === "emulator");
  let avds: string[] = [];
  let accelCheck = { ok: false, output: "Chưa tìm thấy binary emulator" };

  if (emulatorTool?.found && emulatorTool.path) {
    try {
      const { stdout } = await execFileAsync(emulatorTool.path, ["-list-avds"], { timeout: 5000 });
      avds = stdout
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      avds = [];
    }

    try {
      const { stdout } = await execFileAsync(emulatorTool.path, ["-accel-check"], { timeout: 5000 });
      accelCheck = { ok: true, output: stdout.trim() };
    } catch (err) {
      accelCheck = {
        ok: false,
        output: err instanceof Error ? err.message : String(err),
      };
    }
  }

  let freeDiskGb: number | null = null;
  try {
    const stat = fs.statfsSync(process.cwd());
    freeDiskGb = Number(((stat.bavail * stat.bsize) / 1024 ** 3).toFixed(2));
  } catch {
    freeDiskGb = null;
  }

  const hasAdb = Boolean(tools.find((t) => t.name === "adb")?.found);
  const hasEmulator = Boolean(emulatorTool?.found);
  const hasAvdManager = Boolean(tools.find((t) => t.name === "avdmanager")?.found);

  return {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    freeDiskGb,
    androidSdkRoot: sdkRoot,
    systemImages,
    avds,
    accelCheck,
    tools,
    readyForMacAvd: hasAdb && hasEmulator && hasAvdManager && systemImages.length > 0,
  };
}

/**
 * Thực thi lệnh an toàn theo mảng đối số đã kiểm tra, KHÔNG ghép chuỗi lệnh từ tên người dùng (Mục 06).
 */
export async function execSafe(
  binary: string,
  args: string[],
  timeoutMs = 15000,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await execFileAsync(binary, args, {
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout, stderr };
}
