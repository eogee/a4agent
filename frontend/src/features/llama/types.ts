export interface GpuInfo {
  vendor: string;
  name: string;
  vram_gb: number;
  driver_version: string;
  is_nvidia: boolean;
}

export interface EnginePack {
  id: string;
  label: string;
  note: string;
  zips: string[];
  total_bytes: number;
  size_label: string;
  min_nvidia_driver: string;
  needs_nvidia: boolean;
  target_dir?: string;
}

export interface Preset {
  label: string;
  context_tokens: number;
  kv_level: string;
  note: string;
}

export interface Hardware {
  gpus: GpuInfo[];
  best_gpu: GpuInfo | null;
  preset: Preset;
  engine_present: boolean;
  packs: EnginePack[];
  recommended_pack_id: string;
  repo_tag: string;
}

export interface EngineProgress {
  running: boolean;
  stage: string;
  received_bytes: number;
  total_bytes: number;
  indeterminate: boolean;
  error: string;
  done: boolean;
}

export interface LlamaStatus {
  state: string;
  wizard_done: boolean;
  engine_present: boolean;
  engine_dir: string;
  engine_backend: string;
  engine_backend_label: string;
  installed_backends: string[];
  port: number;
  host: string;
  default_model_path: string;
  default_model_name: string;
  mmproj_path: string;
  capabilities: { mtp: string; supports_mtp: boolean; help_probe_done: boolean } | null;
  last_exit_code: number | null;
  downloading: boolean;
  download_progress: EngineProgress;
  gpu: GpuInfo | null;
}

export interface ModelInfo {
  file_path: string;
  file_size: number;
  ok: boolean;
  error: string;
  arch: string;
  layers: number;
  head_count: number;
  head_count_kv: number;
  embedding_length: number;
  native_context: number;
  full_attn_interval: number;
  nextn_predict_layers: number;
  has_nextn_tensors: boolean;
  quant_label: string;
  alias: string;
  is_default: boolean;
  size_gb: number;
}

export interface ModelsPayload {
  dirs: string[];
  models: ModelInfo[];
  default_model_path: string;
}

export interface LlamaSettings {
  port: number;
  host: string;
  engine_dir: string;
  engine_mode: string;
  engine_backend: string;
  default_model_path: string;
  mmproj_path: string;
  infer: {
    context_tokens: number;
    kv_level: string;
    flash_attention: boolean;
    ngl: number;
    threads: number;
    ubatch: number;
    parallel: number;
    mtp_steps: number;
    api_key: string;
    extra_args: string;
  };
  run: {
    auto_trim_ram: boolean;
    trim_delay_seconds: number;
    auto_restart_on_crash: boolean;
  };
}

export interface ConnectInfo {
  base_url: string;
  chat_url: string;
  systemone_url: string;
  models_url: string;
  model: string;
  api_key_set: boolean;
  lan_open: boolean;
  lan_base_url: string | null;
  state: string;
  curl_example: string;
  sdk_example: string;
}

export interface RiskInfo {
  model: ModelInfo;
  context_tokens: number;
  kv_level: string;
  vram_gb: number;
  estimated_vram_gb: number | null;
  risk: string | null;
}

export interface LogLine {
  id: number;
  text: string;
}
