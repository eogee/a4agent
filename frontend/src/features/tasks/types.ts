export type TaskStatus =
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "timeout"
  | "cancelled"
  | "precheck_failed";

export interface SkillRef {
  name: string;
  source_tool: string;
  source_scope: string;
  source_project: string;
  source_path: string;
}

export interface PrecheckStep {
  label?: string;
  ok?: boolean;
  ms?: number;
  detail?: string;
}

export interface Precheck {
  ok?: boolean;
  ms?: number;
  reason?: string;
  steps?: PrecheckStep[];
}

export interface TaskItem {
  id: number;
  prompt: string;
  tool: string;
  tool_label: string;
  working_dir: string;
  timeout_seconds: number;
  status: TaskStatus;
  model: string;
  config_id: number | null;
  exit_code: number | null;
  error_summary: string;
  output_path: string;
  precheck: Precheck;
  created_at: string;
  started_at: string;
  finished_at: string;
  duration_seconds: number | null;
  loop_id: number | null;
  trigger_type: string;
  skills: SkillRef[];
}

export interface TaskArtifact {
  path: string;
  rel: string;
  kind: "created" | "modified" | string;
  exists: boolean;
}

export interface TaskDetail extends TaskItem {
  output: string;
  output_truncated: boolean;
  skill_links: Record<string, unknown>;
  artifacts: TaskArtifact[];
}

export interface EngineInfo {
  tool: string;
  label: string;
  installed: boolean;
  command: string | null;
  version: string;
  error: string;
  current_model: string;
  http?: boolean;
}

export interface EnginesPayload {
  engines: EngineInfo[];
  concurrency: number;
  default_timeout: number;
  running: number;
  active_config: { id: number; name: string; model: string; provider: string } | null;
}

export type ScheduleType = "once" | "interval" | "daily" | "weekly";

export interface LoopItem {
  id: number;
  name: string;
  tool: string;
  tool_label: string;
  task_content: string;
  workdir: string;
  schedule_type: ScheduleType;
  schedule_config: Record<string, unknown>;
  timeout_seconds: number;
  catch_up: boolean;
  enabled: boolean;
  model: string;
  status: string;
  next_run_at: string;
  last_run_at: string;
  running: boolean;
  last_run: TaskItem | null;
  skills: SkillRef[];
}

export interface LoopsPayload {
  loops: LoopItem[];
  scheduler: { running: boolean; scan_interval: number; concurrency?: number };
}

export interface RunList {
  total: number;
  runs: TaskItem[];
}

export interface FullLog {
  path: string;
  size: number;
  truncated: boolean;
  output: string;
}
