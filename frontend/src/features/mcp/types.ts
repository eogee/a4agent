export interface McpCopy {
  name: string;
  transport: string;
  command?: string | null;
  args: string[];
  env: Record<string, string>;
  url?: string | null;
  headers: Record<string, string>;
  cwd?: string | null;
  description: string;
  tool: string;
  scope: "global" | "project";
  project: string | null;
  path: string;
  read_only?: boolean;
  extra?: Record<string, unknown>;
}

export interface McpGroup {
  name: string;
  transport: string;
  end_count: number;
  duplicate: boolean;
  ends: string[];
  read_only: boolean;
  description: string;
  description_source: string;
  custom_description: string;
  config_description: string;
  copies: McpCopy[];
}

export interface McpProject {
  project: string;
  root: string;
  source: string;
  sources: string[];
  servers: McpGroup[];
}

export interface McpDiscover {
  global: McpGroup[];
  projects: McpProject[];
  roots: Record<string, string>;
  project_roots: string[];
  capability: Record<string, string[]>;
  read_only: string[];
  read_only_note: string;
}

export interface McpTrashItem {
  id: number;
  name: string;
  tool: string;
  scope: "global" | "project";
  project: string | null;
  original_path: string;
  trash_time: string;
  days_left: number;
}

export interface McpMigrationLog {
  id: number;
  server_name: string;
  transport: string;
  source: string;
  target: string;
  status: string;
  detail: string;
  migrate_time: string;
}

export interface McpImportResult {
  installed: Array<{ name: string; transport: string }>;
  failed: Array<{ name: string; error: string }>;
  total: number;
}

export interface MigrateResult {
  migrated: number;
  skipped: number;
  conflicts_trashed: number;
  failed: number;
  results: Array<Record<string, unknown>>;
}
