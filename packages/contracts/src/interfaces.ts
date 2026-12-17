import type {
  AutomationStep,
  DeviceSpec,
  DeviceState,
  NetworkHealth,
  NetworkProbeResult,
  NetworkProfile,
  ProviderKind,
  TouchInputRequest,
} from "./schemas.js";

/**
 * Ngữ cảnh bắt buộc cho mọi lời gọi Runtime / Display / Network / Automation (Mục 04).
 */
export interface ProviderContext {
  deviceId: string;
  workerId: string;
  generation: number;
  requestId: string;
  deadlineMs: number;
}

export interface ProviderCapability {
  name: string;
  supported: boolean;
  reason?: string;
}

export interface RuntimeStatusResult {
  deviceId: string;
  state: DeviceState;
  serial: string | null;
  pid: number | null;
  consolePort: number | null;
  capabilities: ProviderCapability[];
  details?: Record<string, unknown>;
}

export interface RuntimeCreateInput {
  runtimeName: string;
  dataPath: string;
  spec: DeviceSpec;
}

export interface RuntimeStartInput {
  runtimeName: string;
  dataPath: string;
  consolePort: number;
  proxyUrl?: string | null;
  spec: DeviceSpec;
}

export interface RuntimeSnapshotInput {
  runtimeName: string;
  dataPath: string;
  snapshotName: string;
  outputDir: string;
}

export interface RuntimeSnapshotResult {
  snapshotPath: string;
  checksum: string;
  sizeBytes: number;
  systemImageVersion: string;
}

/**
 * Hợp đồng tối thiểu Runtime (Mục 04)
 */
export interface RuntimeProvider {
  readonly kind: ProviderKind;
  readonly capabilities: ProviderCapability[];
  create(ctx: ProviderContext, input: RuntimeCreateInput): Promise<RuntimeStatusResult>;
  start(ctx: ProviderContext, input: RuntimeStartInput): Promise<RuntimeStatusResult>;
  inspect(ctx: ProviderContext, runtimeName: string, serial?: string | null): Promise<RuntimeStatusResult>;
  stop(ctx: ProviderContext, serial: string | null, pid: number | null): Promise<RuntimeStatusResult>;
  snapshot(ctx: ProviderContext, input: RuntimeSnapshotInput): Promise<RuntimeSnapshotResult>;
  restore(ctx: ProviderContext, snapshotPath: string, targetDataPath: string): Promise<RuntimeStatusResult>;
  destroy(ctx: ProviderContext, runtimeName: string, dataPath: string): Promise<void>;
}

export interface DisplayOpenResult {
  streamKind: "scrcpy-window" | "scrcpy-embedded" | "thumbnail-poll";
  pid?: number;
  width: number;
  height: number;
  frameVersion: number;
}

/**
 * Hợp đồng tối thiểu Display (Mục 04)
 */
export interface DisplayProvider {
  readonly capabilities: ProviderCapability[];
  open(ctx: ProviderContext, serial: string, windowTitle: string): Promise<DisplayOpenResult>;
  resize(ctx: ProviderContext, width: number, height: number): Promise<{ frameVersion: number }>;
  input(
    ctx: ProviderContext,
    serial: string,
    input: TouchInputRequest,
    screenSize: { width: number; height: number },
  ): Promise<{ accepted: boolean; mappedX?: number; mappedY?: number; latencyMs: number }>;
  close(ctx: ProviderContext): Promise<void>;
}

export interface NetworkPreparedHandle {
  deviceId: string;
  profileId: string;
  effectiveProxyUrl: string | null;
  bridgePid?: number | null;
  bridgePort?: number | null;
}

/**
 * Hợp đồng tối thiểu Network (Mục 04)
 */
export interface NetworkProvider {
  readonly capabilities: ProviderCapability[];
  validate(ctx: ProviderContext, profile: NetworkProfile): Promise<{ valid: boolean; reason?: string }>;
  prepare(
    ctx: ProviderContext,
    profile: NetworkProfile,
    opts: { secret?: string | null; localBridgePort?: number },
  ): Promise<NetworkPreparedHandle>;
  probe(
    ctx: ProviderContext,
    opts: {
      serial: string | null;
      profile: NetworkProfile | null;
      testServerUrl: string;
      correlationId: string;
      knownPublicIps?: string[];
    },
  ): Promise<NetworkProbeResult>;
  release(ctx: ProviderContext, handle: NetworkPreparedHandle): Promise<void>;
}

export interface AutomationSessionHandle {
  sessionId: string;
  deviceId: string;
  serial: string;
  systemPort: number;
  appiumUrl: string;
}

export interface AutomationStepResult {
  stepIndex: number;
  op: AutomationStep["op"];
  ok: boolean;
  observedValue?: string;
  durationMs: number;
  error?: string;
}

/**
 * Hợp đồng tối thiểu Automation (Mục 04)
 */
export interface AutomationProvider {
  readonly capabilities: ProviderCapability[];
  createSession(
    ctx: ProviderContext,
    opts: { serial: string; systemPort: number; appPackage: string },
  ): Promise<AutomationSessionHandle>;
  runStep(
    ctx: ProviderContext,
    session: AutomationSessionHandle,
    stepIndex: number,
    step: AutomationStep,
  ): Promise<AutomationStepResult>;
  cancel(ctx: ProviderContext, sessionId: string): Promise<void>;
  dispose(ctx: ProviderContext, session: AutomationSessionHandle): Promise<void>;
}

export interface SecretStore {
  setSecret(ref: string, value: string): Promise<void>;
  getSecret(ref: string): Promise<string | null>;
  deleteSecret(ref: string): Promise<void>;
}

export interface DeviceHealthSummary {
  state: DeviceState;
  networkHealth: NetworkHealth;
}
