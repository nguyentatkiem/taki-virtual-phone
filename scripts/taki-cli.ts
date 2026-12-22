/**
 * TAKI Virtual Phone CLI (`pnpm taki <command>`)
 * Giao diện dòng lệnh song hành với Web UI & REST API /v1.
 *
 * Ví dụ:
 *   pnpm taki list
 *   pnpm taki create --name TAKI-QA --count 2
 *   pnpm taki clone dev_a --count 2 --prefix TAKI-Clone
 *   pnpm taki start dev_a
 *   pnpm taki stop dev_a
 *   pnpm taki optimize dev_a --scale 0.5
 *   pnpm taki logcat dev_a --lines 50 --filter ActivityManager
 */

const BASE_URL = (process.env.TAKI_CONTROL_URL || "http://127.0.0.1:4010").replace(/\/$/, "") + "/v1";

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function apiCall(path: string, method = "GET", body?: unknown): Promise<any> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-taki-role": "admin",
      "x-taki-actor": "taki-cli",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(`[HTTP ${res.status}] ${data.code || "ERROR"}: ${data.message || text}`);
  }
  return data;
}

const [, , cmd, ...rest] = process.argv;
const { positional, flags } = parseFlags(rest);

if (!cmd || cmd === "help" || cmd === "--help") {
  console.log(`TAKI Virtual Phone CLI (Control Plane: ${BASE_URL})
Lệnh hỗ trợ:
  pnpm taki list
  pnpm taki profiles [--category phone|compact|foldable|tablet|gaming]
  pnpm taki create --name <tên> [--count <1..20>] [--profile <id>] [--random-profiles] [--provider mac-avd]
  pnpm taki clone <deviceId> [--count <1..20>] [--prefix <tiền tố>] [--with-data]
  pnpm taki start <deviceId>
  pnpm taki stop <deviceId>
  pnpm taki optimize <deviceId> [--scale 0.5]
  pnpm taki logcat <deviceId> [--lines 80] [--filter <từ khóa>]
  pnpm taki env`);
  process.exit(0);
}

try {
  if (cmd === "list") {
    const res = await apiCall("/devices");
    console.table(
      res.items.map((d: any) => ({
        id: d.id,
        name: d.name,
        profile: d.spec?.profileId || "-",
        provider: d.provider,
        state: d.state,
        serial: d.serial || "-",
        proxy: d.networkProfileId || "direct",
        lastError: d.lastError || "-",
      })),
    );
  } else if (cmd === "profiles") {
    const qs = typeof flags.category === "string" ? `?category=${encodeURIComponent(flags.category)}` : "";
    const res = await apiCall(`/device-profiles${qs}`);
    console.table(
      res.items.map((p: any) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        screen: `${p.width}x${p.height}@${p.dpi}`,
        ramMb: p.ramMb,
        cpu: p.cpuCores,
      })),
    );
  } else if (cmd === "env") {
    const res = await apiCall("/environment");
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === "create") {
    const baseName = String(flags.name || "TAKI-Phone");
    const count = Math.max(1, Math.min(20, Number(flags.count || 1)));
    const provider = String(flags.provider || "mac-avd");
    const res = await apiCall("/devices/batch-create", "POST", {
      prefix: baseName,
      count,
      provider,
      profileId: typeof flags.profile === "string" ? flags.profile : undefined,
      randomProfiles: Boolean(flags["random-profiles"]),
    });
    for (const item of res.items) {
      console.log(`Đã tạo: ${item.device.name} (${item.device.id}) — hồ sơ ${item.profileName}`);
    }
  } else if (cmd === "clone") {
    const deviceId = positional[0];
    if (!deviceId) throw new Error("Cần truyền <deviceId> cần nhân bản.");
    const res = await apiCall(`/devices/${deviceId}/clone`, "POST", {
      count: Number(flags.count || 1),
      prefix: typeof flags.prefix === "string" ? flags.prefix : undefined,
      includeData: Boolean(flags["with-data"]),
    });
    console.log(`Đã nhân bản ${res.count} máy từ ${deviceId} (ước tính ${res.estimatedGb} GB):`);
    for (const c of res.clones) console.log(`  - ${c.name} (${c.id})`);
  } else if (cmd === "start" || cmd === "stop") {
    const deviceId = positional[0];
    if (!deviceId) throw new Error(`Cần truyền <deviceId> để ${cmd}.`);
    const info = await apiCall(`/devices/${deviceId}`);
    const res = await apiCall(`/devices/${deviceId}/actions`, "POST", {
      action: cmd,
      revision: info.device.revision,
    });
    console.log(JSON.stringify(res, null, 2));
  } else if (cmd === "optimize") {
    const deviceId = positional[0];
    if (!deviceId) throw new Error("Cần truyền <deviceId> để tối ưu.");
    const res = await apiCall(`/devices/${deviceId}/optimize`, "POST", {
      animationScale: Number(flags.scale ?? 0.5),
    });
    console.log(`Đã tối ưu ${deviceId}:`, res.applied.join(", "));
  } else if (cmd === "logcat") {
    const deviceId = positional[0];
    if (!deviceId) throw new Error("Cần truyền <deviceId> để xem logcat.");
    const qs = new URLSearchParams({
      lines: String(flags.lines || 80),
      ...(typeof flags.filter === "string" ? { filter: flags.filter } : {}),
    });
    const res = await apiCall(`/devices/${deviceId}/logcat?${qs.toString()}`);
    console.log(res.lines.join("\n"));
  } else {
    throw new Error(`Không nhận diện lệnh '${cmd}'. Chạy 'pnpm taki help' để xem hướng dẫn.`);
  }
} catch (err) {
  console.error("[taki-cli] Lỗi:", err instanceof Error ? err.message : err);
  process.exit(1);
}
