export interface SkillCopy {
  name: string;
  dir_name: string;
  description: string;
  path: string;
  tool: string;
  scope: "global" | "project";
  project: string | null;
  opencode_visible?: boolean;
  opencode_via?: string;
}

export interface SkillGroup {
  name: string;
  display_name: string;
  description: string;
  ends: string[];
  end_count: number;
  duplicate: boolean;
  opencode_visible: boolean;
  opencode_via: string;
  copies: SkillCopy[];
}

export interface SkillProject {
  project: string;
  root: string;
  source: string;
  sources: string[];
  skills: SkillGroup[];
}

export interface SkillDiscover {
  global: SkillGroup[];
  projects: SkillProject[];
  roots: Record<string, string>;
  project_roots: string[];
  project_hints: unknown;
}

export interface ProjectSourcesData {
  roots: string[];
  defaults: string[];
  ignored: string[];
  hints: {
    enabled: boolean;
    candidate_count: number;
    sources: Array<{ name: string; count: number }>;
    scanned_at: string;
  };
  projects: Array<{
    project: string;
    root: string;
    source: string;
    sources: string[];
    has_skills: boolean;
  }>;
}

export interface SkillTrashItem {
  id: number;
  name: string;
  dir_name: string;
  tool: string;
  scope: "global" | "project";
  project: string | null;
  original_path: string;
  trash_time: string;
  days_left: number;
}

export interface SkillMigrationLog {
  id: number;
  skill_name: string;
  source: string;
  target: string;
  status: string;
  detail: string;
  migrate_time: string;
}

export interface SkillContent {
  name: string;
  description: string;
  dir_name: string;
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  raw: string;
}

export interface MigrateResult {
  migrated: number;
  skipped: number;
  conflicts_trashed: number;
  failed: number;
  results: Array<Record<string, unknown>>;
}
