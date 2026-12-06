import { formatBytes } from "@/features/update/logic";
import type {
  StrataComponents,
  StrataPackageRef,
  StrataRunConfigSummary,
  StrataStatus,
} from "./types";

export function progressPercent(received: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)));
}

export function isRunning(state: string | undefined): boolean {
  return state === "running" || state === "starting";
}

/** 接入地址统一用回环地址；监听 0.0.0.0 时客户端仍可用 127.0.0.1。 */
export function connectBaseUrl(port: number): string {
  return `http://127.0.0.1:${port || 8080}/v1`;
}

export function packageVersion(ref: StrataPackageRef | null | undefined): string {
  if (!ref) return "";
  if (typeof ref === "string") return ref;
  return typeof ref.version === "string" ? ref.version : "";
}

export function packageSizeBytes(ref: StrataPackageRef | null | undefined): number {
  if (!ref || typeof ref === "string") return 0;
  if (typeof ref.size === "number" && ref.size > 0) return ref.size;
  return typeof ref.size_bytes === "number" ? ref.size_bytes : 0;
}

export function packageSizeLabel(ref: StrataPackageRef | null | undefined): string {
  if (!ref) return "";
  if (typeof ref !== "string" && typeof ref.size_label === "string" && ref.size_label) {
    return ref.size_label;
  }
  const bytes = packageSizeBytes(ref);
  return bytes > 0 ? formatBytes(bytes) : "";
}

export function packageMinDriver(ref: StrataPackageRef | null | undefined): string {
  if (!ref || typeof ref === "string") return "";
  return typeof ref.min_driver === "string" ? ref.min_driver : "";
}

/** 组件缺失（Control 或引擎未安装）。 */
export function componentsMissing(status: StrataStatus): boolean {
  return !status.control_version || !status.engine_present;
}

/** 存在上一代（可回滚）——以组件仓库中已安装版本数为准。 */
export function hasPreviousGeneration(components: StrataComponents | null): boolean {
  if (!components) return false;
  return (
    (components.control?.installed?.length ?? 0) > 1 ||
    (components.engine?.installed?.length ?? 0) > 1
  );
}

/** 运行配置摘要转成稳定的键值对（键名原样，标签由组件侧映射）。 */
export function runConfigEntries(
  summary: StrataRunConfigSummary | null | undefined,
): Array<[string, string]> {
  if (!summary || typeof summary !== "object") return [];
  return Object.entries(summary).map(([key, value]) => [
    key,
    typeof value === "boolean" ? (value ? "on" : "off") : String(value),
  ]);
}
