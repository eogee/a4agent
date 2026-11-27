import { ApiError } from "./api";

type Fmt = (template: string, ...vars: Array<string | number>) => string;

export function errorMessage(error: unknown, fmt: Fmt): string {
  if (error instanceof ApiError) {
    if (error.code === "backend" && error.detail) return error.detail;
    if (error.code === "http") return fmt("请求失败（HTTP {0}）", error.status);
    if (error.code === "json") return fmt("响应不是有效 JSON（HTTP {0}）", error.status);
  }
  return error instanceof Error ? error.message : String(error);
}
