import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require("node:sqlite") as typeof import("node:sqlite");
import {
  TakiError,
  type ControlLease,
  type CreateDeviceRequest,
  type CreateNetworkProfileRequest,
  type DeviceRecord,
  type DeviceState,
  type FailPolicy,
  type JobRecord,
  type JobState,
  type LeaseMode,
  type NetworkHealth,
  type NetworkProbeResult,
  type NetworkProfile,
  type SnapshotRecord,
  type WorkerRegistration,
} from "@taki/contracts";
import { redactSecrets } from "@taki/providers";
import { SQLITE_MIGRATIONS } from "./migrations.js";

export interface AuditRecord {
  id: string;
  actor: string;
  action: string;
  target: string;
  outcome: string;
  requestId: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface WorkerRecord extends WorkerRegistration {
  status: "online" | "offline";
  draining: boolean;
  lastHeartbeatAt: string;
  createdAt: string;
}

export interface JobStepRecord {
  id: string;
  jobId: string;
  stepIndex: number;
  op: string;
  target: string | null;
  status: string;
  attempt: number;
  observedValue: string | null;
  durationMs: number;
  error: string | null;
  createdAt: string;
}

export class ControlStore {
  public readonly db: DatabaseSyncType;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.migrate();
  }

  public migrate(): number[] {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = this.db
      .prepare("SELECT version FROM schema_migrations")
      .all() as Array<{ version: number }>;
    const applied = new Set(appliedRows.map((r) => r.version));
    const newlyApplied: number[] = [];

    for (const mig of SQLITE_MIGRATIONS) {
      if (applied.has(mig.version)) continue;
      this.db.exec(mig.sql);
      this.db
        .prepare("INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)")
        .run(mig.version, mig.name, new Date().toISOString());
      newlyApplied.push(mig.version);
    }
    return newlyApplied;
  }

  public close(): void {
    this.db.close();
  }

  public backupTo(destPath: string): void {
    if (this.dbPath === ":memory:") {
      throw new TakiError("UNSUPPORTED", "Không thể sao lưu tệp từ cơ sở dữ liệu trong bộ nhớ.");
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    // Flush toàn bộ dữ liệu từ WAL về tệp chính trước khi sao lưu (Mục 05)
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    fs.copyFileSync(this.dbPath, destPath);
  }

  // --- WORKERS ---
  public upsertWorker(reg: WorkerRegistration): WorkerRecord {
    const now = new Date().toISOString();
    const existing = this.db.prepare("SELECT created_at, draining FROM workers WHERE id = ?").get(reg.id) as
      | { created_at: string; draining: number }
      | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE workers SET hostname=?, base_url=?, platform=?, version=?, max_devices=?,
           cpu_cores=?, ram_total_mb=?, ram_available_mb=?, disk_available_gb=?,
           capabilities_json=?, status='online', last_heartbeat_at=? WHERE id=?`,
        )
        .run(
          reg.hostname,
          reg.baseUrl,
          reg.platform,
          reg.version,
          reg.maxDevices,
          reg.cpuCores,
          reg.ramTotalMb,
          reg.ramAvailableMb,
          reg.diskAvailableGb,
          JSON.stringify(reg.capabilities),
          now,
          reg.id,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO workers(id, hostname, base_url, platform, version, max_devices,
           cpu_cores, ram_total_mb, ram_available_mb, disk_available_gb, capabilities_json,
           status, draining, last_heartbeat_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online', 0, ?, ?)`,
        )
        .run(
          reg.id,
          reg.hostname,
          reg.baseUrl,
          reg.platform,
          reg.version,
          reg.maxDevices,
          reg.cpuCores,
          reg.ramTotalMb,
          reg.ramAvailableMb,
          reg.diskAvailableGb,
          JSON.stringify(reg.capabilities),
          now,
          now,
        );
    }

    return this.getWorker(reg.id)!;
  }

  public getWorker(id: string): WorkerRecord | null {
    const row = this.db.prepare("SELECT * FROM workers WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapWorker(row);
  }

  public listWorkers(): WorkerRecord[] {
    const rows = this.db.prepare("SELECT * FROM workers ORDER BY created_at ASC").all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapWorker(r));
  }

  public setWorkerDraining(id: string, draining: boolean): WorkerRecord {
    const res = this.db.prepare("UPDATE workers SET draining = ? WHERE id = ?").run(draining ? 1 : 0, id);
    if (res.changes === 0) throw new TakiError("NOT_FOUND", `Không tìm thấy worker ${id}`);
    return this.getWorker(id)!;
  }

  public heartbeatWorker(id: string, stats?: { ramAvailableMb?: number; diskAvailableGb?: number }): WorkerRecord {
    const now = new Date().toISOString();
    const existing = this.getWorker(id);
    if (!existing) throw new TakiError("NOT_FOUND", `Không tìm thấy worker ${id}`);
    this.db
      .prepare(
        `UPDATE workers SET status='online', last_heartbeat_at=?, ram_available_mb=?, disk_available_gb=? WHERE id=?`,
      )
      .run(
        now,
        stats?.ramAvailableMb ?? existing.ramAvailableMb,
        stats?.diskAvailableGb ?? existing.diskAvailableGb,
        id,
      );
    return this.getWorker(id)!;
  }

  private mapWorker(row: Record<string, unknown>): WorkerRecord {
    const lastHb = String(row.last_heartbeat_at);
    const stale = Date.now() - Date.parse(lastHb) > 45_000;
    return {
      id: String(row.id),
      hostname: String(row.hostname),
      baseUrl: String(row.base_url),
      platform: String(row.platform) as WorkerRecord["platform"],
      version: String(row.version),
      maxDevices: Number(row.max_devices),
      cpuCores: Number(row.cpu_cores),
      ramTotalMb: Number(row.ram_total_mb),
      ramAvailableMb: Number(row.ram_available_mb),
      diskAvailableGb: Number(row.disk_available_gb),
      capabilities: JSON.parse(String(row.capabilities_json)) as string[],
      status: stale ? "offline" : (String(row.status) as "online" | "offline"),
      draining: Number(row.draining) === 1,
      lastHeartbeatAt: lastHb,
      createdAt: String(row.created_at),
    };
  }

  // --- DEVICES ---
  public createDevice(input: CreateDeviceRequest, dataRoot: string): DeviceRecord {
    const id = input.id ?? `dev_${crypto.randomBytes(4).toString("hex")}`;
    const runtimeName = input.runtimeName ?? id;
    const workerId = input.workerId ?? this.pickWorker(input.provider) ?? "worker-mac-local";
    const dataPath = path.join(dataRoot, id);
    const now = new Date().toISOString();

    try {
      this.db
        .prepare(
          `INSERT INTO devices(id, name, provider, worker_id, runtime_name, data_path, spec_json, state, network_health, generation, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'STOPPED', 'UNKNOWN', 0, 1, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.provider,
          workerId,
          runtimeName,
          dataPath,
          JSON.stringify(input.spec),
          now,
          now,
        );
    } catch (err) {
      throw new TakiError("CONFLICT", `Thiết bị trùng mã (${id}) hoặc trùng tên runtime (${runtimeName}) trên worker ${workerId}.`, {
        details: { cause: err instanceof Error ? err.message : String(err) },
      });
    }

    if (input.networkProfileId) {
      const profile = this.getNetworkProfile(input.networkProfileId);
      if (!profile) {
        throw new TakiError("VALIDATION_ERROR", `Hồ sơ mạng ${input.networkProfileId} không tồn tại.`);
      }
      this.db
        .prepare(
          `INSERT INTO device_network_bindings(device_id, profile_id, desired_revision, applied_revision, fail_policy, pending_restart, updated_at)
           VALUES (?, ?, ?, 0, 'fail_closed', 0, ?)`,
        )
        .run(id, profile.id, profile.revision, now);
    }

    return this.getDevice(id)!;
  }

  private pickWorker(provider: string): string | null {
    const workers = this.listWorkers().filter(
      (w) => w.status === "online" && !w.draining && w.platform === provider,
    );
    if (workers.length === 0) return null;
    workers.sort((a, b) => b.ramAvailableMb - a.ramAvailableMb);
    return workers[0].id;
  }

  public getDevice(id: string): DeviceRecord | null {
    const row = this.db
      .prepare(
        `SELECT d.*, rs.serial, rs.console_port, rs.uiautomator_port,
                nb.profile_id, nb.pending_restart
         FROM devices d
         LEFT JOIN runtime_sessions rs ON rs.device_id = d.id AND rs.ended_at IS NULL
         LEFT JOIN device_network_bindings nb ON nb.device_id = d.id
         WHERE d.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapDevice(row);
  }

  public listDevices(filters?: { state?: string; provider?: string; q?: string; limit?: number; offset?: number }): {
    items: DeviceRecord[];
    total: number;
  } {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.state) {
      where.push("d.state = ?");
      params.push(filters.state);
    }
    if (filters?.provider) {
      where.push("d.provider = ?");
      params.push(filters.provider);
    }
    if (filters?.q) {
      where.push("(LOWER(d.name) LIKE ? OR LOWER(d.id) LIKE ?)");
      const like = `%${filters.q.toLowerCase()}%`;
      params.push(like, like);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const countRow = this.db
      .prepare(`SELECT COUNT(*) as total FROM devices d ${whereSql}`)
      .get(...params) as { total: number };

    const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 200);
    const offset = Math.max(filters?.offset ?? 0, 0);

    const rows = this.db
      .prepare(
        `SELECT d.*, rs.serial, rs.console_port, rs.uiautomator_port,
                nb.profile_id, nb.pending_restart
         FROM devices d
         LEFT JOIN runtime_sessions rs ON rs.device_id = d.id AND rs.ended_at IS NULL
         LEFT JOIN device_network_bindings nb ON nb.device_id = d.id
         ${whereSql}
         ORDER BY d.created_at ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    return {
      items: rows.map((r) => this.mapDevice(r)),
      total: countRow.total,
    };
  }

  public updateDeviceState(
    deviceId: string,
    opts: {
      state?: DeviceState;
      networkHealth?: NetworkHealth;
      incrementGeneration?: boolean;
      expectedRevision?: number;
      lastError?: string | null;
    },
  ): DeviceRecord {
    const current = this.getDevice(deviceId);
    if (!current) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${deviceId}`);
    if (opts.expectedRevision !== undefined && current.revision !== opts.expectedRevision) {
      throw new TakiError(
        "STALE_REVISION",
        `Phiên bản thiết bị không khớp (gửi ${opts.expectedRevision}, hiện tại ${current.revision}). Hãy tải lại trạng thái mới nhất.`,
      );
    }

    const nextGen = opts.incrementGeneration ? current.generation + 1 : current.generation;
    const nextRev = current.revision + 1;
    const now = new Date().toISOString();
    const nextLastError =
      opts.lastError !== undefined
        ? opts.lastError
          ? redactSecrets(opts.lastError)
          : null
        : opts.state === "READY"
          ? null
          : current.lastError ?? null;

    this.db
      .prepare(
        `UPDATE devices SET state=?, network_health=?, generation=?, revision=?, last_error=?, updated_at=? WHERE id=?`,
      )
      .run(
        opts.state ?? current.state,
        opts.networkHealth ?? current.networkHealth,
        nextGen,
        nextRev,
        nextLastError,
        now,
        deviceId,
      );

    return this.getDevice(deviceId)!;
  }

  public deleteDevice(deviceId: string, expectedRevision: number): { deletedConfig: boolean; dataPath: string } {
    const current = this.getDevice(deviceId);
    if (!current) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${deviceId}`);
    if (current.revision !== expectedRevision) {
      throw new TakiError(
        "STALE_REVISION",
        `Không thể xóa vì phiên bản thiết bị đã thay đổi (gửi ${expectedRevision}, hiện tại ${current.revision}).`,
      );
    }
    if (current.state === "READY" || current.state === "STARTING") {
      throw new TakiError("DEVICE_RUNNING", "Không thể xóa thiết bị đang chạy. Hãy tắt máy trước khi xóa.");
    }

    this.db.prepare("DELETE FROM devices WHERE id = ?").run(deviceId);
    return { deletedConfig: true, dataPath: current.dataPath };
  }

  private mapDevice(row: Record<string, unknown>): DeviceRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      provider: String(row.provider) as DeviceRecord["provider"],
      workerId: String(row.worker_id),
      runtimeName: String(row.runtime_name),
      dataPath: String(row.data_path),
      spec: JSON.parse(String(row.spec_json)),
      state: String(row.state) as DeviceState,
      networkHealth: String(row.network_health) as NetworkHealth,
      generation: Number(row.generation),
      revision: Number(row.revision),
      serial: row.serial ? String(row.serial) : null,
      consolePort: row.console_port !== null && row.console_port !== undefined ? Number(row.console_port) : null,
      uiautomatorPort:
        row.uiautomator_port !== null && row.uiautomator_port !== undefined ? Number(row.uiautomator_port) : null,
      networkProfileId: row.profile_id ? String(row.profile_id) : null,
      pendingNetworkRestart: Number(row.pending_restart ?? 0) === 1,
      lastError: row.last_error ? String(row.last_error) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // --- RUNTIME SESSIONS & RESOURCE LEASES (Mục 05) ---
  public openRuntimeSession(opts: {
    deviceId: string;
    workerId: string;
    generation: number;
    serial: string;
    pid: number | null;
    consolePort: number;
    uiautomatorPort: number;
  }): { sessionId: string } {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const sessionId = `sess_${crypto.randomBytes(6).toString("hex")}`;

    // Đóng phiên cũ nếu có
    this.closeRuntimeSession(opts.deviceId);

    this.db
      .prepare(
        `INSERT INTO runtime_sessions(id, device_id, generation, serial, pid, console_port, uiautomator_port, started_at, heartbeat_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        sessionId,
        opts.deviceId,
        opts.generation,
        opts.serial,
        opts.pid,
        opts.consolePort,
        opts.uiautomatorPort,
        now,
        now,
      );

    // Giữ cổng độc quyền cho consolePort & uiautomatorPort
    try {
      this.db
        .prepare(
          `INSERT INTO resource_leases(id, worker_id, resource_type, value, session_id, expires_at)
           VALUES (?, ?, 'console_port', ?, ?, ?)`,
        )
        .run(`rl_${crypto.randomBytes(4).toString("hex")}`, opts.workerId, String(opts.consolePort), sessionId, expiresAt);

      this.db
        .prepare(
          `INSERT INTO resource_leases(id, worker_id, resource_type, value, session_id, expires_at)
           VALUES (?, ?, 'uiautomator_port', ?, ?, ?)`,
        )
        .run(
          `rl_${crypto.randomBytes(4).toString("hex")}`,
          opts.workerId,
          String(opts.uiautomatorPort),
          sessionId,
          expiresAt,
        );
    } catch {
      this.closeRuntimeSession(opts.deviceId);
      throw new TakiError("CONFLICT", `Xung đột cổng (${opts.consolePort}/${opts.uiautomatorPort}) trên worker ${opts.workerId}.`);
    }

    return { sessionId };
  }

  public closeRuntimeSession(deviceId: string): void {
    const active = this.db
      .prepare("SELECT id FROM runtime_sessions WHERE device_id = ? AND ended_at IS NULL")
      .all(deviceId) as Array<{ id: string }>;
    const now = new Date().toISOString();
    for (const s of active) {
      this.db.prepare("DELETE FROM resource_leases WHERE session_id = ?").run(s.id);
      this.db.prepare("UPDATE runtime_sessions SET ended_at = ? WHERE id = ?").run(now, s.id);
    }
  }

  public allocateFreePorts(workerId: string): { consolePort: number; uiautomatorPort: number } {
    const usedRows = this.db
      .prepare("SELECT resource_type, value FROM resource_leases WHERE worker_id = ?")
      .all(workerId) as Array<{ resource_type: string; value: string }>;
    const usedConsole = new Set(usedRows.filter((r) => r.resource_type === "console_port").map((r) => Number(r.value)));
    const usedUi = new Set(usedRows.filter((r) => r.resource_type === "uiautomator_port").map((r) => Number(r.value)));

    let consolePort = 5554;
    while (usedConsole.has(consolePort) && consolePort < 5680) consolePort += 2;
    let uiautomatorPort = 8201;
    while (usedUi.has(uiautomatorPort) && uiautomatorPort < 8350) uiautomatorPort += 1;

    return { consolePort, uiautomatorPort };
  }

  /**
   * Đối soát tiến trình và phiên chạy khi Control Plane khởi động lại (Mục 01 bước 5, Mục 05 & 11).
   * - Giữ nguyên phiên có serial còn sống trong danh sách `liveSerials`.
   * - Đóng phiên & giải phóng cổng mồ côi chỉ sau khi xác nhận tiến trình/serial không còn sống.
   * - Đưa máy đang ở trạng thái trung gian STARTING/STOPPING về UNKNOWN/STOPPED an toàn.
   */
  public reconcileRuntimeSessions(liveSerials: Set<string> = new Set()): {
    keptSessions: string[];
    cleanedSessions: string[];
    markedUnknownDevices: string[];
  } {
    const activeRows = this.db
      .prepare("SELECT id, device_id, serial FROM runtime_sessions WHERE ended_at IS NULL")
      .all() as Array<{ id: string; device_id: string; serial: string | null }>;

    const keptSessions: string[] = [];
    const cleanedSessions: string[] = [];
    const markedUnknownDevices: string[] = [];
    const now = new Date().toISOString();

    for (const row of activeRows) {
      if (row.serial && liveSerials.has(row.serial)) {
        keptSessions.push(row.id);
        continue;
      }
      this.db.prepare("DELETE FROM resource_leases WHERE session_id = ?").run(row.id);
      this.db.prepare("UPDATE runtime_sessions SET ended_at = ? WHERE id = ?").run(now, row.id);
      cleanedSessions.push(row.id);

      const dev = this.getDevice(row.device_id);
      if (dev && (dev.state === "READY" || dev.state === "STARTING" || dev.state === "STOPPING")) {
        this.updateDeviceState(row.device_id, { state: "UNKNOWN" });
        markedUnknownDevices.push(row.device_id);
      }
    }

    // Dọn control_leases đã hết hạn
    this.db.prepare("DELETE FROM control_leases WHERE expires_at <= ?").run(now);
    return { keptSessions, cleanedSessions, markedUnknownDevices };
  }

  // --- CONTROL LEASES (Mục 05 & 09) ---
  public acquireLease(deviceId: string, ownerId: string, mode: LeaseMode, ttlSeconds: number): ControlLease {
    const device = this.getDevice(deviceId);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${deviceId}`);

    const nowIso = new Date().toISOString();
    // Dọn quyền hết hạn
    this.db.prepare("DELETE FROM control_leases WHERE expires_at <= ?").run(nowIso);

    if (mode === "control") {
      const existingControl = this.db
        .prepare("SELECT id, owner_id FROM control_leases WHERE device_id = ? AND mode = 'control' AND expires_at > ?")
        .get(deviceId, nowIso) as { id: string; owner_id: string } | undefined;

      if (existingControl && existingControl.owner_id !== ownerId) {
        throw new TakiError(
          "LEASE_CONFLICT",
          `Thiết bị ${device.name} đang được giữ quyền điều khiển bởi '${existingControl.owner_id}'. Bạn chỉ có thể mở ở chế độ xem.`,
        );
      }
      if (existingControl && existingControl.owner_id === ownerId) {
        this.db.prepare("DELETE FROM control_leases WHERE id = ?").run(existingControl.id);
      }
    }

    const id = `lease_${crypto.randomBytes(6).toString("hex")}`;
    const rawToken = `tk_${crypto.randomBytes(18).toString("hex")}`;
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

    this.db
      .prepare(
        `INSERT INTO control_leases(id, device_id, owner_id, mode, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, deviceId, ownerId, mode, tokenHash, expiresAt, nowIso);

    return {
      id,
      deviceId,
      ownerId,
      mode,
      token: rawToken,
      expiresAt,
      createdAt: nowIso,
    };
  }

  public verifyControlLease(deviceId: string, rawToken: string): { valid: boolean; ownerId?: string } {
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const nowIso = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT owner_id FROM control_leases WHERE device_id = ? AND mode = 'control' AND token_hash = ? AND expires_at > ?`,
      )
      .get(deviceId, tokenHash, nowIso) as { owner_id: string } | undefined;
    return row ? { valid: true, ownerId: row.owner_id } : { valid: false };
  }

  public renewLease(leaseId: string, ttlSeconds = 120): ControlLease {
    const row = this.db.prepare("SELECT * FROM control_leases WHERE id = ?").get(leaseId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new TakiError("NOT_FOUND", `Không tìm thấy phiên giữ máy ${leaseId}`);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    this.db.prepare("UPDATE control_leases SET expires_at = ? WHERE id = ?").run(expiresAt, leaseId);
    return {
      id: String(row.id),
      deviceId: String(row.device_id),
      ownerId: String(row.owner_id),
      mode: String(row.mode) as LeaseMode,
      expiresAt,
      createdAt: String(row.created_at),
    };
  }

  public releaseLease(leaseId: string): boolean {
    const res = this.db.prepare("DELETE FROM control_leases WHERE id = ?").run(leaseId);
    return res.changes > 0;
  }

  public listActiveLeases(deviceId?: string): ControlLease[] {
    const nowIso = new Date().toISOString();
    const rows = (
      deviceId
        ? this.db
            .prepare("SELECT * FROM control_leases WHERE device_id = ? AND expires_at > ?")
            .all(deviceId, nowIso)
        : this.db.prepare("SELECT * FROM control_leases WHERE expires_at > ?").all(nowIso)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      deviceId: String(r.device_id),
      ownerId: String(r.owner_id),
      mode: String(r.mode) as LeaseMode,
      expiresAt: String(r.expires_at),
      createdAt: String(r.created_at),
    }));
  }

  // --- NETWORK PROFILES & PROBES (Mục 07) ---
  public createNetworkProfile(
    input: CreateNetworkProfileRequest,
    secretRef: string | null,
  ): NetworkProfile {
    const id = input.id ?? `net_${crypto.randomBytes(4).toString("hex")}`;
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO network_profiles(id, name, protocol, host, port, secret_ref, expected_public_ip, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.protocol,
          input.host,
          input.port,
          secretRef,
          input.expectedPublicIp ?? null,
          now,
          now,
        );
    } catch {
      throw new TakiError("CONFLICT", `Hồ sơ mạng với mã '${id}' đã tồn tại.`);
    }
    return this.getNetworkProfile(id)!;
  }

  public getNetworkProfile(id: string): NetworkProfile | null {
    const row = this.db.prepare("SELECT * FROM network_profiles WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return this.mapNetworkProfile(row);
  }

  public listNetworkProfiles(): NetworkProfile[] {
    const rows = this.db.prepare("SELECT * FROM network_profiles ORDER BY created_at ASC").all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapNetworkProfile(r));
  }

  public bindNetworkProfile(
    deviceId: string,
    profileId: string | null,
    failPolicy: FailPolicy,
    expectedRevision: number,
  ): { device: DeviceRecord; pendingRestart: boolean } {
    const device = this.getDevice(deviceId);
    if (!device) throw new TakiError("NOT_FOUND", `Không tìm thấy thiết bị ${deviceId}`);
    if (device.revision !== expectedRevision) {
      throw new TakiError("STALE_REVISION", "Phiên bản thiết bị đã cũ khi gán hồ sơ mạng.");
    }
    if (failPolicy === "strict_isolated" && device.provider === "mac-avd") {
      throw new TakiError(
        "UNSUPPORTED",
        "Chế độ cách ly nghiêm ngặt (strict_isolated) chỉ được bật trên nền tảng Linux có kiểm soát đường ra độc lập.",
      );
    }

    let desiredRevision = 1;
    if (profileId) {
      const profile = this.getNetworkProfile(profileId);
      if (!profile) throw new TakiError("NOT_FOUND", `Không tìm thấy hồ sơ mạng ${profileId}`);
      desiredRevision = profile.revision;
    }

    const isRunning = device.state === "READY" || device.state === "STARTING";
    const pendingRestart = isRunning ? 1 : 0;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO device_network_bindings(device_id, profile_id, desired_revision, applied_revision, fail_policy, pending_restart, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           profile_id = excluded.profile_id,
           desired_revision = excluded.desired_revision,
           fail_policy = excluded.fail_policy,
           pending_restart = excluded.pending_restart,
           updated_at = excluded.updated_at`,
      )
      .run(deviceId, profileId, desiredRevision, isRunning ? 0 : desiredRevision, failPolicy, pendingRestart, now);

    const updated = this.updateDeviceState(deviceId, {});
    return { device: updated, pendingRestart: isRunning };
  }

  public recordNetworkProbe(result: NetworkProbeResult): void {
    const id = `probe_${crypto.randomBytes(6).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO network_probes(id, device_id, profile_id, correlation_id, ok, observed_ip, proxy_matched, duplicate_public_ip_warning, protocols_json, error, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        result.deviceId,
        result.profileId,
        result.correlationId,
        result.ok ? 1 : 0,
        result.observedIp,
        result.proxyMatched ? 1 : 0,
        result.duplicatePublicIpWarning ? 1 : 0,
        JSON.stringify(result.protocols),
        result.error ?? null,
        result.checkedAt,
      );

    this.updateDeviceState(result.deviceId, {
      networkHealth: result.ok ? "HEALTHY" : "FAILED",
    });
  }

  public listNetworkProbes(deviceId?: string): NetworkProbeResult[] {
    const rows = (
      deviceId
        ? this.db
            .prepare("SELECT * FROM network_probes WHERE device_id = ? ORDER BY checked_at DESC LIMIT 50")
            .all(deviceId)
        : this.db.prepare("SELECT * FROM network_probes ORDER BY checked_at DESC LIMIT 100").all()
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      deviceId: String(r.device_id),
      profileId: r.profile_id ? String(r.profile_id) : null,
      correlationId: String(r.correlation_id),
      checkedAt: String(r.checked_at),
      ok: Number(r.ok) === 1,
      observedIp: r.observed_ip ? String(r.observed_ip) : null,
      proxyMatched: Number(r.proxy_matched) === 1,
      duplicatePublicIpWarning: Number(r.duplicate_public_ip_warning) === 1,
      protocols: JSON.parse(String(r.protocols_json)),
      error: r.error ? String(r.error) : null,
    }));
  }

  private mapNetworkProfile(row: Record<string, unknown>): NetworkProfile {
    return {
      id: String(row.id),
      name: String(row.name),
      protocol: String(row.protocol) as NetworkProfile["protocol"],
      host: String(row.host),
      port: Number(row.port),
      secretRef: row.secret_ref ? String(row.secret_ref) : null,
      expectedPublicIp: row.expected_public_ip ? String(row.expected_public_ip) : null,
      revision: Number(row.revision),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // --- JOBS & JOB STEPS (Mục 05, 09, 10) ---
  public createJob(opts: {
    deviceId: string | null;
    generation: number | null;
    type: string;
    dedupeKey?: string | null;
    deadline?: string | null;
    payload?: Record<string, unknown>;
  }): { job: JobRecord; deduplicated: boolean } {
    if (opts.dedupeKey) {
      const existing = this.db.prepare("SELECT * FROM jobs WHERE dedupe_key = ?").get(opts.dedupeKey) as
        | Record<string, unknown>
        | undefined;
      if (existing) {
        return { job: this.mapJob(existing), deduplicated: true };
      }
    }

    const id = `j_${crypto.randomBytes(5).toString("hex")}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO jobs(id, device_id, generation, type, state, dedupe_key, deadline, result_ref, error, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, NULL, NULL, ?, ?, ?)`,
      )
      .run(
        id,
        opts.deviceId,
        opts.generation,
        opts.type,
        opts.dedupeKey ?? null,
        opts.deadline ?? null,
        opts.payload ? JSON.stringify(opts.payload) : null,
        now,
        now,
      );

    return { job: this.getJob(id)!, deduplicated: false };
  }

  public updateJob(id: string, patch: { state?: JobState; resultRef?: string | null; error?: string | null }): JobRecord {
    const existing = this.getJob(id);
    if (!existing) throw new TakiError("NOT_FOUND", `Không tìm thấy tác vụ ${id}`);
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE jobs SET state=?, result_ref=?, error=?, updated_at=? WHERE id=?")
      .run(
        patch.state ?? existing.state,
        patch.resultRef !== undefined ? patch.resultRef : existing.resultRef,
        patch.error !== undefined ? (patch.error ? redactSecrets(patch.error) : null) : existing.error,
        now,
        id,
      );
    return this.getJob(id)!;
  }

  public getJob(id: string): JobRecord | null {
    const row = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.mapJob(row) : null;
  }

  public listJobs(deviceId?: string): JobRecord[] {
    const rows = (
      deviceId
        ? this.db.prepare("SELECT * FROM jobs WHERE device_id = ? ORDER BY created_at DESC LIMIT 100").all(deviceId)
        : this.db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 100").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapJob(r));
  }

  public addJobStep(step: Omit<JobStepRecord, "id" | "createdAt">): JobStepRecord {
    const id = `js_${crypto.randomBytes(5).toString("hex")}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO job_steps(id, job_id, step_index, op, target, status, attempt, observed_value, duration_ms, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        step.jobId,
        step.stepIndex,
        step.op,
        step.target,
        step.status,
        step.attempt,
        step.observedValue,
        step.durationMs,
        step.error,
        now,
      );
    return { ...step, id, createdAt: now };
  }

  public listJobSteps(jobId: string): JobStepRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM job_steps WHERE job_id = ? ORDER BY step_index ASC, attempt ASC")
      .all(jobId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      stepIndex: Number(r.step_index),
      op: String(r.op),
      target: r.target ? String(r.target) : null,
      status: String(r.status),
      attempt: Number(r.attempt),
      observedValue: r.observed_value ? String(r.observed_value) : null,
      durationMs: Number(r.duration_ms),
      error: r.error ? String(r.error) : null,
      createdAt: String(r.created_at),
    }));
  }

  private mapJob(row: Record<string, unknown>): JobRecord {
    return {
      id: String(row.id),
      deviceId: row.device_id ? String(row.device_id) : null,
      generation: row.generation !== null && row.generation !== undefined ? Number(row.generation) : null,
      type: String(row.type),
      state: String(row.state) as JobState,
      dedupeKey: row.dedupe_key ? String(row.dedupe_key) : null,
      deadline: row.deadline ? String(row.deadline) : null,
      resultRef: row.result_ref ? String(row.result_ref) : null,
      error: row.error ? String(row.error) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // --- SNAPSHOTS ---
  public createSnapshotRecord(input: Omit<SnapshotRecord, "id" | "createdAt">): SnapshotRecord {
    const id = `snap_${crypto.randomBytes(5).toString("hex")}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO snapshots(id, device_id, name, provider, system_image_version, checksum, size_bytes, storage_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.deviceId,
        input.name,
        input.provider,
        input.systemImageVersion,
        input.checksum,
        input.sizeBytes,
        input.storagePath,
        now,
      );
    return { ...input, id, createdAt: now };
  }

  public getSnapshot(id: string): SnapshotRecord | null {
    const r = this.db.prepare("SELECT * FROM snapshots WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return this.mapSnapshot(r);
  }

  public listSnapshots(deviceId?: string): SnapshotRecord[] {
    const rows = (
      deviceId
        ? this.db.prepare("SELECT * FROM snapshots WHERE device_id = ? ORDER BY created_at DESC").all(deviceId)
        : this.db.prepare("SELECT * FROM snapshots ORDER BY created_at DESC").all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSnapshot(r));
  }

  public deleteSnapshot(id: string): SnapshotRecord {
    const snap = this.getSnapshot(id);
    if (!snap) throw new TakiError("NOT_FOUND", `Không tìm thấy bản lưu ${id}`);
    this.db.prepare("DELETE FROM snapshots WHERE id = ?").run(id);
    return snap;
  }

  private mapSnapshot(r: Record<string, unknown>): SnapshotRecord {
    return {
      id: String(r.id),
      deviceId: String(r.device_id),
      name: String(r.name),
      provider: String(r.provider) as SnapshotRecord["provider"],
      systemImageVersion: String(r.system_image_version),
      checksum: String(r.checksum),
      sizeBytes: Number(r.size_bytes),
      storagePath: String(r.storage_path),
      createdAt: String(r.created_at),
    };
  }

  // --- AUDIT LOGS (Mục 05 & 08) ---
  public writeAudit(entry: {
    actor: string;
    action: string;
    target: string;
    outcome: "ok" | "error" | "denied";
    requestId: string;
    details?: Record<string, unknown>;
  }): AuditRecord {
    const id = `aud_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    const safeDetails = entry.details ? JSON.parse(redactSecrets(JSON.stringify(entry.details))) : null;
    this.db
      .prepare(
        `INSERT INTO audit_logs(id, actor, action, target, outcome, request_id, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        entry.actor,
        entry.action,
        entry.target,
        entry.outcome,
        entry.requestId,
        safeDetails ? JSON.stringify(safeDetails) : null,
        now,
      );
    return {
      id,
      actor: entry.actor,
      action: entry.action,
      target: entry.target,
      outcome: entry.outcome,
      requestId: entry.requestId,
      details: safeDetails,
      createdAt: now,
    };
  }

  public listAudit(filters?: { target?: string; outcome?: string; limit?: number }): AuditRecord[] {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (filters?.target) {
      where.push("target = ?");
      params.push(filters.target);
    }
    if (filters?.outcome) {
      where.push("outcome = ?");
      params.push(filters.outcome);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 500);
    const rows = this.db
      .prepare(`SELECT * FROM audit_logs ${whereSql} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      actor: String(r.actor),
      action: String(r.action),
      target: String(r.target),
      outcome: String(r.outcome),
      requestId: String(r.request_id),
      details: r.details_json ? JSON.parse(String(r.details_json)) : null,
      createdAt: String(r.created_at),
    }));
  }

  // --- APP SETTINGS (AVD storage dir, license, update check) ---
  public getSetting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  public setSetting(key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_settings(key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, now);
  }

  public listSettings(): Record<string, string> {
    const rows = this.db.prepare("SELECT key, value FROM app_settings").all() as Array<{
      key: string;
      value: string;
    }>;
    const out: Record<string, string> = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  }
}
