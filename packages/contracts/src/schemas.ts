import { z } from "zod";

export const DeviceStateSchema = z.enum([
  "CREATING",
  "STOPPED",
  "STARTING",
  "READY",
  "STOPPING",
  "ERROR",
  "UNKNOWN",
]);
export type DeviceState = z.infer<typeof DeviceStateSchema>;

export const NetworkHealthSchema = z.enum([
  "UNKNOWN",
  "HEALTHY",
  "DEGRADED",
  "FAILED",
]);
export type NetworkHealth = z.infer<typeof NetworkHealthSchema>;

export const ProviderKindSchema = z.enum([
  "mac-avd",
  "usb-real",
  "linux-avd",
  "linux-docker-android",
  "linux-redroid",
]);
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

export const DeviceSpecSchema = z.object({
  profileId: z.string().max(64).optional(),
  systemImage: z.string().min(1).default("system-images;android-34;google_apis;arm64-v8a"),
  abi: z.enum(["arm64-v8a", "x86_64"]).default("arm64-v8a"),
  width: z.number().int().min(320).max(3840).default(720),
  height: z.number().int().min(480).max(3840).default(1280),
  dpi: z.number().int().min(120).max(640).default(320),
  ramMb: z.number().int().min(1024).max(16384).default(4096),
  vmHeapMb: z.number().int().min(128).max(1024).optional(),
  refreshRateHz: z.number().int().min(30).max(120).optional(),
  vulkanEnabled: z.boolean().optional(),
  enableAudio: z.boolean().optional(),
  cpuCores: z.number().int().min(1).max(16).default(4),
  diskGb: z.number().int().min(1).max(128).default(12),
});
export type DeviceSpec = z.infer<typeof DeviceSpecSchema>;

export const CreateDeviceRequestSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{1,31}$/, "Mã thiết bị chỉ gồm chữ thường, số, gạch dưới hoặc gạch ngang")
    .optional(),
  name: z.string().min(1).max(64),
  provider: ProviderKindSchema.default("mac-avd"),
  workerId: z.string().min(1).optional(),
  runtimeName: z
    .string()
    .regex(/^[a-zA-Z0-9._-]{1,48}$/)
    .optional(),
  networkProfileId: z.string().optional(),
  spec: DeviceSpecSchema.default({}),
});
export type CreateDeviceRequest = z.infer<typeof CreateDeviceRequestSchema>;

export const DeviceRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: ProviderKindSchema,
  workerId: z.string(),
  runtimeName: z.string(),
  dataPath: z.string(),
  spec: DeviceSpecSchema,
  state: DeviceStateSchema,
  networkHealth: NetworkHealthSchema,
  generation: z.number().int().nonnegative(),
  revision: z.number().int().positive(),
  serial: z.string().nullable().optional(),
  consolePort: z.number().int().nullable().optional(),
  uiautomatorPort: z.number().int().nullable().optional(),
  networkProfileId: z.string().nullable().optional(),
  pendingNetworkRestart: z.boolean().optional(),
  lastError: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DeviceRecord = z.infer<typeof DeviceRecordSchema>;

export const DeviceActionSchema = z.object({
  action: z.enum(["start", "stop", "restart"]),
  revision: z.number().int().positive(),
});
export type DeviceAction = z.infer<typeof DeviceActionSchema>;

export const LeaseModeSchema = z.enum(["view", "control"]);
export type LeaseMode = z.infer<typeof LeaseModeSchema>;

export const CreateLeaseRequestSchema = z.object({
  ownerId: z.string().min(1).max(128),
  mode: LeaseModeSchema,
  ttlSeconds: z.number().int().min(15).max(3600).default(120),
});
export type CreateLeaseRequest = z.infer<typeof CreateLeaseRequestSchema>;

export const ControlLeaseSchema = z.object({
  id: z.string(),
  deviceId: z.string(),
  ownerId: z.string(),
  mode: LeaseModeSchema,
  token: z.string().optional(),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type ControlLease = z.infer<typeof ControlLeaseSchema>;

export const ProxyProtocolSchema = z.enum(["direct", "http", "https", "socks5"]);
export type ProxyProtocol = z.infer<typeof ProxyProtocolSchema>;

export const FailPolicySchema = z.enum([
  "fail_closed",
  "degrade_warn",
  "strict_isolated",
]);
export type FailPolicy = z.infer<typeof FailPolicySchema>;

export const CreateNetworkProfileRequestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,31}$/).optional(),
  name: z.string().min(1).max(64),
  protocol: ProxyProtocolSchema,
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  username: z.string().max(128).optional(),
  password: z.string().max(256).optional(),
  expectedPublicIp: z.string().max(64).optional(),
  notes: z.string().max(500).optional(),
});
export type CreateNetworkProfileRequest = z.infer<typeof CreateNetworkProfileRequestSchema>;

export const NetworkProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  protocol: ProxyProtocolSchema,
  host: z.string(),
  port: z.number().int(),
  secretRef: z.string().nullable(),
  expectedPublicIp: z.string().nullable().optional(),
  revision: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type NetworkProfile = z.infer<typeof NetworkProfileSchema>;

export const BindNetworkRequestSchema = z.object({
  profileId: z.string().nullable(),
  failPolicy: FailPolicySchema.default("fail_closed"),
  revision: z.number().int().positive(),
});
export type BindNetworkRequest = z.infer<typeof BindNetworkRequestSchema>;

export const ProtocolProbeOutcomeSchema = z.enum([
  "routed",
  "blocked",
  "bypassed",
  "unmeasured",
]);
export type ProtocolProbeOutcome = z.infer<typeof ProtocolProbeOutcomeSchema>;

export const NetworkProbeResultSchema = z.object({
  deviceId: z.string(),
  profileId: z.string().nullable(),
  correlationId: z.string(),
  checkedAt: z.string(),
  ok: z.boolean(),
  observedIp: z.string().nullable(),
  proxyMatched: z.boolean(),
  duplicatePublicIpWarning: z.boolean(),
  protocols: z.object({
    http: ProtocolProbeOutcomeSchema,
    https: ProtocolProbeOutcomeSchema,
    udp: ProtocolProbeOutcomeSchema,
    dns: ProtocolProbeOutcomeSchema,
    ipv6: ProtocolProbeOutcomeSchema,
  }),
  error: z.string().nullable().optional(),
});
export type NetworkProbeResult = z.infer<typeof NetworkProbeResultSchema>;

export const TouchInputRequestSchema = z.object({
  leaseToken: z.string().min(1),
  generation: z.number().int().nonnegative(),
  frameVersion: z.number().int().nonnegative().default(0),
  kind: z.enum(["tap", "swipe", "key", "text", "pinch_in", "pinch_out"]),
  x: z.number().min(0).max(1).optional(),
  y: z.number().min(0).max(1).optional(),
  endX: z.number().min(0).max(1).optional(),
  endY: z.number().min(0).max(1).optional(),
  durationMs: z.number().int().min(10).max(5000).optional(),
  keyCode: z.string().max(64).optional(),
  text: z.string().max(512).optional(),
});
export type TouchInputRequest = z.infer<typeof TouchInputRequestSchema>;

export const CreateSnapshotRequestSchema = z.object({
  name: z.string().min(1).max(64),
  notes: z.string().max(256).optional(),
});

export const RestoreSnapshotRequestSchema = z.object({
  targetDeviceId: z.string().min(1),
  createBackupFirst: z.boolean().default(true),
  confirmOverwrite: z.literal(true),
});

export const SnapshotRecordSchema = z.object({
  id: z.string(),
  deviceId: z.string(),
  name: z.string(),
  provider: ProviderKindSchema,
  systemImageVersion: z.string(),
  checksum: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  storagePath: z.string(),
  createdAt: z.string(),
});
export type SnapshotRecord = z.infer<typeof SnapshotRecordSchema>;

export const AutomationOpSchema = z.enum([
  "launchApp",
  "relaunchApp",
  "assertText",
  "assertNotEmpty",
  "tap",
  "inputText",
  "wait",
  "pressKey",
  "screenshot",
]);
export type AutomationOp = z.infer<typeof AutomationOpSchema>;

export const AutomationStepSchema = z.object({
  op: AutomationOpSchema,
  target: z.string().max(128).optional(),
  value: z.string().max(512).optional(),
  timeoutMs: z.number().int().min(100).max(60000).default(10000),
});
export type AutomationStep = z.infer<typeof AutomationStepSchema>;

export const AutomationPlanSchema = z.object({
  deviceId: z.string().min(1),
  maxSteps: z.number().int().min(1).max(50).default(20),
  timeoutSec: z.number().int().min(5).max(600).default(90),
  allowedPackages: z.array(z.string().min(1)).default(["vn.taki.sampleapp"]),
  preconditions: z.array(z.string()).default([]),
  expectedOutcome: z.string().optional(),
  steps: z.array(AutomationStepSchema).min(1).max(50),
});
export type AutomationPlan = z.infer<typeof AutomationPlanSchema>;

export const CreateRunRequestSchema = z.object({
  name: z.string().min(1).max(128),
  plan: AutomationPlanSchema,
  approvedBy: z.string().min(1).default("operator"),
});
export type CreateRunRequest = z.infer<typeof CreateRunRequestSchema>;

export const JobStateSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type JobState = z.infer<typeof JobStateSchema>;

export const JobRecordSchema = z.object({
  id: z.string(),
  deviceId: z.string().nullable(),
  generation: z.number().int().nullable(),
  type: z.string(),
  state: JobStateSchema,
  dedupeKey: z.string().nullable(),
  deadline: z.string().nullable(),
  resultRef: z.string().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type JobRecord = z.infer<typeof JobRecordSchema>;

export const WorkerRegistrationSchema = z.object({
  id: z.string().min(1).max(64),
  hostname: z.string().min(1),
  baseUrl: z.string().url(),
  platform: ProviderKindSchema,
  version: z.string().min(1),
  maxDevices: z.number().int().min(1).max(64).default(6),
  cpuCores: z.number().int().min(1),
  ramTotalMb: z.number().int().min(1024),
  ramAvailableMb: z.number().int().nonnegative(),
  diskAvailableGb: z.number().nonnegative(),
  capabilities: z.array(z.string()),
});
export type WorkerRegistration = z.infer<typeof WorkerRegistrationSchema>;

export const EventEnvelopeSchema = z.object({
  type: z.string(),
  deviceId: z.string().optional(),
  generation: z.number().int().optional(),
  seq: z.number().int().positive(),
  timestamp: z.string(),
  requestId: z.string().optional(),
  payload: z.record(z.unknown()).optional(),
});
export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;
