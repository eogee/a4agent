import type { LoopItem, TaskStatus } from "./types";

export const STATUS_KEYS: Record<TaskStatus, string> = {
  pending: "排队中",
  running: "执行中",
  success: "已完成",
  failed: "失败",
  timeout: "超时",
  cancelled: "已取消",
  precheck_failed: "预检未通过",
};

export const WEEKDAYS_ZH = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
export const WEEKDAYS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function isActiveStatus(status: TaskStatus): boolean {
  return status === "pending" || status === "running";
}

export function parseServerTime(text: string): Date | null {
  if (!text) return null;
  const date = new Date(text.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function countdownSeconds(nextRunAt: string, now: number): number {
  const date = parseServerTime(nextRunAt);
  if (!date) return 0;
  return Math.max(0, Math.floor((date.getTime() - now) / 1000));
}

export function formatCountdown(seconds: number, lang: "zh" | "en"): string {
  if (seconds <= 0) return lang === "zh" ? "即将执行" : "Due now";
  if (seconds < 60) {
    return lang === "zh" ? String(seconds) + " 秒后" : `in ${seconds}s`;
  }
  if (seconds < 3600) {
    const minutes = Math.ceil(seconds / 60);
    return lang === "zh" ? String(minutes) + " 分后" : `in ${minutes} min`;
  }
  if (seconds < 86400) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.ceil((seconds % 3600) / 60);
    if (!minutes) return lang === "zh" ? String(hours) + " 小时后" : `in ${hours} h`;
    return lang === "zh"
      ? String(hours) + " 小时 " + String(minutes) + " 分后"
      : `in ${hours} h ${minutes} min`;
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.ceil((seconds % 86400) / 3600);
  if (!hours) return lang === "zh" ? String(days) + " 天后" : `in ${days} d`;
  return lang === "zh"
    ? String(days) + " 天 " + String(hours) + " 小时后"
    : `in ${days} d ${hours} h`;
}

export function formatDuration(seconds: number | null, lang: "zh" | "en"): string {
  if (seconds === null || seconds === undefined) return "-";
  if (seconds < 60) return lang === "zh" ? String(seconds) + " 秒" : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (lang === "en") return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
  return rest
    ? String(minutes) + " 分 " + String(rest) + " 秒"
    : String(minutes) + " 分";
}

export function scheduleLine(loop: LoopItem, lang: "zh" | "en"): string {
  const config = loop.schedule_config || {};
  if (loop.schedule_type === "once") {
    return lang === "zh"
      ? String(config.run_at ?? "") + " 执行一次"
      : `Once at ${String(config.run_at ?? "")}`;
  }
  if (loop.schedule_type === "interval") {
    const minutes = Number(config.minutes || 0);
    if (minutes && minutes % 1440 === 0) {
      const days = minutes / 1440;
      return lang === "zh" ? "每 " + String(days) + " 天" : `Every ${days} day(s)`;
    }
    if (minutes && minutes % 60 === 0) {
      const hours = minutes / 60;
      return lang === "zh" ? "每 " + String(hours) + " 小时" : `Every ${hours} hour(s)`;
    }
    return lang === "zh" ? "每 " + String(minutes) + " 分钟" : `Every ${minutes} min`;
  }
  if (loop.schedule_type === "daily") {
    return lang === "zh"
      ? "每天 " + String(config.time ?? "")
      : `Daily at ${String(config.time ?? "")}`;
  }
  const days = (config.weekdays as number[] | undefined) ?? [];
  const names = days
    .map((day) => (lang === "zh" ? WEEKDAYS_ZH[day - 1] : WEEKDAYS_EN[day - 1]))
    .filter(Boolean);
  if (lang === "zh") return "每周" + names.join("、") + " " + String(config.time ?? "");
  return `Weekly on ${names.join(", ")} at ${String(config.time ?? "")}`;
}

export function timeoutOptions(scheduled: boolean): number[] {
  return scheduled ? [300, 600, 1800, 3600, 7200, 14400] : [300, 600, 1800, 3600];
}

export function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function isUnderRoot(path: string, root: string): boolean {
  const p = normalizePath(path);
  const r = normalizePath(root);
  return !!p && !!r && (p === r || p.startsWith(`${r}/`));
}

export function scheduleConfig(
  type: string,
  values: {
    intervalMinutes: number;
    dailyTime: string;
    weeklyDays: number[];
    weeklyTime: string;
    onceAt: string;
  },
): Record<string, unknown> {
  if (type === "interval") return { minutes: Number(values.intervalMinutes) };
  if (type === "daily") return { time: values.dailyTime };
  if (type === "weekly") return { weekdays: [...values.weeklyDays].sort((a, b) => a - b), time: values.weeklyTime };
  return { run_at: values.onceAt.replace("T", " ") };
}
