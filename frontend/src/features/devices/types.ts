export interface ListenerInfo {
  bound: boolean;
  port: number;
  error?: string;
}

export interface InstanceStatus {
  name: string;
  state: string;
  pid: number | null;
  exit_code: number | null;
  port: number | null;
  config_dir: string;
  config_file: string;
  cert_ready: boolean;
  log: string[];
}

export interface RuntimeStatus {
  state: string;
  pid: number | null;
  exit_code: number | null;
  port: number | null;
  config_dir: string;
  config_file: string;
  node_path: string;
  python: string;
  cert_tool: string;
  auto_start: boolean;
  cert_ready: boolean;
  log: string[];
  instances: InstanceStatus[];
  listener: ListenerInfo;
}

export interface RuntimeConfig {
  auto_start: boolean;
  node_path: string;
  python: string;
  cert_tool: string;
  extra_args: string[];
  instances: string[];
}

export interface PoolEntry {
  device_id: string;
  ip: string;
  port: number;
  hostname: string;
  version: string;
  caps: string[];
  first_seen: number;
  last_seen: number;
  online?: boolean;
  manual?: boolean;
}

export interface ManualEntry {
  ip: string;
  port: number;
  added_at: number;
  label: string;
}

export interface PoolSnapshot {
  entries: PoolEntry[];
  manual: ManualEntry[];
  listener: ListenerInfo;
}

export interface DeviceEntry {
  name: string;
  device_id: string;
  ip: string;
  port: number;
  identity: string;
  cert_fingerprint: string;
  hostname: string;
  added_at: number;
  last_seen: number | null;
  info: Record<string, unknown>;
  /** 跨网远控的 Airhand 身份绑定（契约 DD-4）；未绑定为空对象 */
  airhand?: { hostKey?: string; boundAt?: number; relayServer?: string };
}

export interface SessionStatus {
  session_id: string;
  event: string;
  state: string;
  agent: string;
  workspace: string;
  summary: string;
  ts: number;
  age_seconds: number;
  stale: boolean;
  event_label?: string;
  state_label?: string;
}

export interface DeviceStatus {
  device: string;
  hostname: string;
  last_error: string | null;
  sessions: SessionStatus[];
}

export interface DeviceList {
  devices: DeviceEntry[];
}

export interface DeviceStatusList {
  devices: DeviceStatus[];
}

export interface PairBegin {
  session_id: string;
  state: string;
  expires_at: number;
}

export interface JobResult {
  id: string;
  status: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  duration: number | null;
  cmd?: string;
  shell?: string;
  cwd?: string | null;
  started_at?: number;
  ended_at?: number | null;
}

export interface RemoteTask {
  id: string;
  identity: string;
  cmd: string;
  shell: string;
  cwd: string | null;
  status: string;
  exit_code: number | null;
  started_at: number;
  ended_at: number | null;
  duration: number | null;
}

export interface RemoteTaskList {
  entries: RemoteTask[];
  total: number;
}

export interface RemoteTaskDetail extends RemoteTask {
  stdout: string;
  stderr: string;
}

export interface HostStatusView {
  state: "unconfigured" | "stopped" | "starting" | "running" | "error" | string;
  pid: number | null;
  relay: string;
  configured: boolean;
  adopted: boolean;
  uptimeSeconds: number;
  codes: {
    controlCode: string | null;
    pairingCode: string | null;
    pairingLocked: boolean;
    relay: string | null;
    updatedAt: number | null;
  };
  lastError: { code: string; message: string } | null;
  logTail: string[];
}

export interface InstallSkillResult {
  installed: Array<{ tool: string; path: string }>;
  skipped: Array<{ tool: string; path: string; reason: string }>;
  total: number;
}
