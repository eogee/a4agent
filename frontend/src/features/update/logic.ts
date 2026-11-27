export interface UpdateCheck {
  status: "update_available" | "up_to_date" | "ignored" | "too_old" | "error";
  current_version?: string;
  latest_version?: string;
  notes?: string;
  notes_url?: string;
  prerelease?: boolean;
  downloaded?: boolean;
  downloaded_version?: string;
  error?: string;
}

export interface DownloadProgress {
  status: "queued" | "downloading" | "done" | "cancelled" | "failed";
  version?: string;
  downloaded?: number;
  total?: number;
  path?: string | null;
  error?: string | null;
}

export interface BreakingChange {
  affectedBelow: string;
  landedIn: string;
  title: string;
  detail: string;
}

export const BREAKING_CHANGES: BreakingChange[] = [
  {
    affectedBelow: "0.5.0",
    landedIn: "0.5.1",
    title: "DSH / ZCode / Pi 不再由 a4agent 代管 API 配置",
    detail:
      "这三端应用自带完整的供应商配置界面，由你在应用内自行配置更可靠。你原先用 a4agent 配的条目已自动清理（清理前已做永久快照），你自己配的 provider 与 Key 一概未动。如需继续使用，请到各应用设置里重新配置一次。",
  },
];

export function parseVersion(value: string | undefined): [number, number, number] {
  const match = String(value || "").match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3] || 0)];
}

export function compareVersion(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

export function breakingChangesFor(currentVersion?: string, latestVersion?: string): BreakingChange[] {
  const current = parseVersion(currentVersion);
  const latest = parseVersion(latestVersion);
  return BREAKING_CHANGES.filter(
    (change) =>
      compareVersion(current, parseVersion(change.affectedBelow)) <= 0 &&
      compareVersion(latest, parseVersion(change.landedIn)) >= 0,
  );
}

export function formatBytes(value?: number): string {
  let n = value || 0;
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let index = 0;
  while (n >= 1024 && index < units.length - 1) {
    n /= 1024;
    index++;
  }
  return `${n >= 10 ? n.toFixed(0) : n.toFixed(1)} ${units[index]}`;
}
