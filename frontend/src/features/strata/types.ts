/** 与 docs/strata-接口冻结.md（WP1 契约 V1）对齐的类型定义。 */

export interface StrataLogLine {
  id: number;
  text: string;
}

export type StrataState = "stopped" | "starting" | "running" | "failed";

export interface StrataConflict {
  llama_running: boolean;
  port_free: boolean;
  owner: string;
}

export interface StrataProgress {
  running: boolean;
  stage: string;
  received_bytes: number;
  total_bytes: number;
  indeterminate?: boolean;
  error: string;
  done: boolean;
}

export interface StrataHealth {
  loaded?: boolean;
  version?: string;
  model?: string;
  [key: string]: unknown;
}

/** run_config 中只读展示的关键参数；后端未提供时为 null / 缺省。 */
export type StrataRunConfigSummary = Record<string, string | number | boolean>;

export interface StrataStatus {
  state: StrataState | string;
  engine_present: boolean;
  control_version: string;
  engine_version: string;
  port: number;
  host: string;
  run_config_path: string;
  model_name: string;
  health: StrataHealth | null;
  last_exit_code: number | null;
  last_error: string;
  downloading: boolean;
  download_progress: StrataProgress | null;
  update_available: boolean;
  conflict: StrataConflict | null;
  /** 契约未列出的可选字段：后端若在 status 里附带运行配置摘要，则只读展示。 */
  run_config_summary?: StrataRunConfigSummary | null;
}

/** 版本引用：契约写的是字符串；若后端改为对象（含体积/驱动要求），前端两种都兼容。 */
export type StrataPackageRef =
  | string
  | {
      version?: string;
      size?: number;
      size_bytes?: number;
      size_label?: string;
      min_driver?: string;
      asset?: string;
      sha256?: string;
      shape?: string;
      variant?: string;
      [key: string]: unknown;
    };

export interface StrataVersionPair {
  control: StrataPackageRef;
  engine: StrataPackageRef;
}

export interface StrataUpdateCheck {
  checked_at: string;
  current: StrataVersionPair;
  latest: StrataVersionPair | null;
  update_available: boolean;
  can_update: boolean;
  block_reason: string;
  /** 查新失败时后端附带的错误文案（HTTP 仍为 200）。 */
  error?: string;
  from_cache?: boolean;
}

export interface StrataUpdateConfig {
  feed_url: string;
  proxy: string;
  last_check_at: string;
  latest: StrataUpdateCheck["latest"];
}

export interface StrataManagedConfig {
  model_dir: string;
  ple_gguf: string;
  mmproj: string;
  model_name: string;
  max_context: number;
  kv: string;
  spec: number;
  prefill: number;
  mtp: boolean;
  vram_reserve_mib: number;
  parallel: number;
  expert_cache: string;
  vision: boolean;
}

export interface StrataConfig {
  port: number;
  host: string;
  mode: "managed" | "file";
  managed: StrataManagedConfig;
  run_config_path: string;
  component_root: string;
  update: StrataUpdateConfig;
  run: { auto_restart_on_crash: boolean };
  /** 契约未列出的可选字段：后端若在 config 里附带运行配置摘要，则只读展示。 */
  run_config_summary?: StrataRunConfigSummary | null;
}

export interface StrataConfigSavePayload {
  port: number;
  host: string;
  mode: "managed" | "file";
  managed?: Partial<StrataManagedConfig>;
  run_config_path?: string;
  update?: { proxy?: string };
  run: { auto_restart_on_crash: boolean };
}

export interface StrataComponentEntry {
  version: string;
  path: string;
  size: number;
}

export interface StrataComponents {
  control: { active: string; installed: StrataComponentEntry[] };
  engine: { active: string; installed: StrataComponentEntry[] };
  /** 契约列出的 shape 包清单；当前后端未返回，按可选处理。 */
  packs?: Array<{
    shape: string;
    variant: string;
    version: string;
    size: number;
    min_driver: string;
  }>;
}

export interface StrataAdoptResult {
  ok: boolean;
  model_name: string;
  missing: string[];
}

export interface StrataPrepareProgress {
  running: boolean;
  done: boolean;
  error: string;
  stage: string;
  stage_index: number;
  stages: string[];
  detail: string;
  started_at: string;
  finished_at: string;
  run_config_path: string;
  log_path: string;
}
