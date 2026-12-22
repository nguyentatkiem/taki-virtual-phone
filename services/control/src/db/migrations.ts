export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const SQLITE_MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "001_initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        worker_id TEXT NOT NULL,
        runtime_name TEXT NOT NULL,
        data_path TEXT NOT NULL,
        spec_json TEXT NOT NULL,
        state TEXT NOT NULL,
        network_health TEXT NOT NULL DEFAULT 'UNKNOWN',
        generation INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(worker_id, runtime_name)
      );

      CREATE TABLE IF NOT EXISTS runtime_sessions (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL,
        serial TEXT,
        pid INTEGER,
        console_port INTEGER,
        uiautomator_port INTEGER,
        started_at TEXT NOT NULL,
        heartbeat_at TEXT NOT NULL,
        ended_at TEXT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_runtime_sessions_one_active
        ON runtime_sessions(device_id)
        WHERE ended_at IS NULL;

      CREATE TABLE IF NOT EXISTS resource_leases (
        id TEXT PRIMARY KEY,
        worker_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        value TEXT NOT NULL,
        session_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        UNIQUE(worker_id, resource_type, value)
      );

      CREATE TABLE IF NOT EXISTS network_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        protocol TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        secret_ref TEXT,
        expected_public_ip TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS device_network_bindings (
        device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
        profile_id TEXT REFERENCES network_profiles(id) ON DELETE SET NULL,
        desired_revision INTEGER NOT NULL DEFAULT 1,
        applied_revision INTEGER NOT NULL DEFAULT 0,
        fail_policy TEXT NOT NULL DEFAULT 'fail_closed',
        pending_restart INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS control_leases (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        device_id TEXT,
        generation INTEGER,
        type TEXT NOT NULL,
        state TEXT NOT NULL,
        dedupe_key TEXT,
        deadline TEXT,
        result_ref TEXT,
        error TEXT,
        payload_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_dedupe
        ON jobs(dedupe_key)
        WHERE dedupe_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS job_steps (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
        step_index INTEGER NOT NULL,
        op TEXT NOT NULL,
        target TEXT,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 1,
        observed_value TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        system_image_version TEXT NOT NULL,
        checksum TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        storage_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        outcome TEXT NOT NULL,
        request_id TEXT NOT NULL,
        details_json TEXT,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: "002_workers_and_network_probes",
    sql: `
      CREATE TABLE IF NOT EXISTS workers (
        id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        base_url TEXT NOT NULL,
        platform TEXT NOT NULL,
        version TEXT NOT NULL,
        max_devices INTEGER NOT NULL DEFAULT 6,
        cpu_cores INTEGER NOT NULL,
        ram_total_mb INTEGER NOT NULL,
        ram_available_mb INTEGER NOT NULL,
        disk_available_gb REAL NOT NULL,
        capabilities_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'online',
        draining INTEGER NOT NULL DEFAULT 0,
        last_heartbeat_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS network_probes (
        id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        profile_id TEXT,
        correlation_id TEXT NOT NULL,
        ok INTEGER NOT NULL,
        observed_ip TEXT,
        proxy_matched INTEGER NOT NULL,
        duplicate_public_ip_warning INTEGER NOT NULL DEFAULT 0,
        protocols_json TEXT NOT NULL,
        error TEXT,
        checked_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: "003_device_last_error",
    sql: `
      ALTER TABLE devices ADD COLUMN last_error TEXT;
    `,
  },
  {
    version: 4,
    name: "004_app_settings",
    sql: `
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
];
