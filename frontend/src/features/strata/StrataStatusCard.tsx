import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { componentsMissing, isRunning } from "./logic";
import type { StrataStatus } from "./types";

function stateText(state: string, t: (text: string) => string): string {
  if (state === "running") return t("运行中");
  if (state === "starting") return t("启动中");
  if (state === "failed") return t("失败");
  return t("已停止");
}

export function StrataStatusCard({
  status,
  busy,
  onStart,
  onStop,
  onCheckUpdate,
}: {
  status: StrataStatus;
  busy: "" | "start" | "stop";
  onStart: () => void;
  onStop: () => void;
  onCheckUpdate: () => void;
}) {
  const { t, fmt } = useI18n();
  const state = status.state || "stopped";
  const running = isRunning(state);
  const missing = componentsMissing(status);
  const blockedByLlama = status.conflict?.llama_running === true;
  const portBlocked =
    status.conflict !== null &&
    status.conflict !== undefined &&
    status.conflict.port_free === false &&
    status.conflict.owner !== "strata";
  const canStart = !running && !missing && !blockedByLlama && !portBlocked;
  const canStop = running;
  const healthy = status.health?.loaded === true;

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium",
            state === "running" && "bg-accent text-accent-foreground",
            state === "starting" && "bg-warning/10 text-warning",
            state === "failed" && "bg-destructive/10 text-destructive",
            state !== "running" && state !== "starting" && state !== "failed" && "bg-muted text-muted-foreground",
          )}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              state === "running" && "bg-success",
              state === "starting" && "bg-warning",
              state === "failed" && "bg-destructive",
              state !== "running" && state !== "starting" && state !== "failed" && "bg-muted-foreground/50",
            )}
            aria-hidden
          />
          {stateText(state, t)}
        </span>

        <span className="text-sm font-semibold">
          {status.model_name || t("未设置模型")}
        </span>
        <span className="text-xs text-muted-foreground">
          {fmt("端口 {0}", status.port)} · {status.host === "0.0.0.0" ? t("局域网开放") : t("仅本机")}
        </span>
        <span className="text-xs text-muted-foreground">
          {status.control_version
            ? fmt("Control {0}", status.control_version)
            : t("Control 未安装")}
          {" · "}
          {status.engine_version
            ? fmt("引擎 {0}", status.engine_version)
            : t("引擎未安装")}
        </span>

        {state === "running" && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("size-1.5 rounded-full", healthy ? "bg-success" : "bg-warning")} aria-hidden />
            {healthy ? t("健康检查已通过") : t("等待健康检查通过…")}
          </span>
        )}
        {state !== "running" && typeof status.last_exit_code === "number" && status.last_exit_code !== 0 && (
          <span className="text-xs text-muted-foreground">
            {fmt("上次退出码 {0}", status.last_exit_code)}
          </span>
        )}

        {status.downloading && (
          <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
            {t("组件下载中")}
          </span>
        )}

        <span className="flex-1" />
        <Button type="button" size="sm" onClick={onStart} disabled={!canStart || busy === "start"}>
          {t("启动服务")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onStop}
          disabled={!canStop || busy === "stop"}
        >
          {t("停止服务")}
        </Button>
      </div>

      {state === "failed" && status.last_error && (
        <div className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <p className="font-medium">{t("服务启动失败")}</p>
          <p className="mt-1 break-all whitespace-pre-wrap">{status.last_error}</p>
        </div>
      )}

      {missing && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          <span className="min-w-0 flex-1">
            {t("Control 或引擎组件尚未安装：请先检查更新并下载，安装完成后即可启动。")}
          </span>
          <Button type="button" size="xs" variant="outline" onClick={onCheckUpdate}>
            {t("检查更新")}
          </Button>
        </div>
      )}

      {blockedByLlama && (
        <div className="mt-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          {t("llama.cpp 服务正在运行：同一时间只能运行一个本地推理服务，请先在 llama.cpp 控制台停止服务再启动 Strata。")}
        </div>
      )}

      {!blockedByLlama && portBlocked && (
        <div className="mt-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          {fmt("端口 {0} 已被其他程序占用：请停止占用进程，或到下方「推理设置」改用其他端口。", status.port)}
        </div>
      )}
    </section>
  );
}
