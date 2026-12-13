import { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { ToolBadge } from "@/features/inventory/shared";
import { cn } from "@/lib/utils";
import { STATUS_KEYS, formatDuration } from "./logic";
import type { FullLog, LoopItem, RunList, TaskDetail, TaskItem } from "./types";

export function TaskStatusBadge({ status }: { status: TaskItem["status"] }) {
  const { t } = useI18n();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium",
        status === "success" && "bg-muted text-foreground/80",
        status === "pending" && "bg-muted text-muted-foreground",
        status === "running" && "bg-accent text-accent-foreground",
        ["failed", "timeout", "precheck_failed"].includes(status) && "bg-destructive/10 text-destructive",
        status === "cancelled" && "bg-muted text-muted-foreground",
      )}
    >
      {status === "running" && <span className="size-1.5 rounded-full bg-success" aria-hidden />}
      {t(STATUS_KEYS[status] ?? status)}
    </span>
  );
}

export function TaskDetailDialog({
  taskId,
  onOpenChange,
}: {
  taskId: number | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt, lang } = useI18n();
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (taskId === null) return;
    setLoading(true);
    setError("");
    setDetail(null);
    apiGet<TaskDetail>(`/tasks/${taskId}`)
      .then(setDetail)
      .catch((err) => setError(errorMessage(err, fmt)))
      .finally(() => setLoading(false));
  }, [taskId]);

  const openArtifact = async (id: number, path: string, reveal: boolean) => {
    try {
      await apiSend(`/tasks/${id}/open-artifact`, "POST", { path, reveal });
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  return (
    <Dialog open={taskId !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle>{fmt("任务 #{0} 产出", taskId ?? "")}</DialogTitle>
        </DialogHeader>
        <OverlayScrollbar className="max-h-[62vh]" scrollClassName="pr-1">
          {loading ? (
            <p className="p-4 text-sm text-muted-foreground">{t("加载中…")}</p>
          ) : error ? (
            <p className="p-4 text-sm text-destructive">{error}</p>
          ) : detail ? (
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <TaskStatusBadge status={detail.status} />
                <ToolBadge tool={detail.tool} />
                <span>#{detail.id}</span>
                <span className="text-muted-foreground">
                  {fmt("耗时 {0}", formatDuration(detail.duration_seconds, lang))}
                </span>
                <span className="text-muted-foreground">
                  {fmt("退出码 {0}", detail.exit_code ?? "-")}
                </span>
              </div>
              <p className="text-xs break-all text-muted-foreground">
                {fmt("产出路径：{0}", detail.output_path || "-")}
              </p>
              {detail.skills.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {fmt("技能 {0} 个：{1}", detail.skills.length, detail.skills.map((skill) => skill.name).join("、"))}
                </p>
              )}
              {Object.keys(detail.skill_links || {}).length > 0 && (
                <div className="rounded-md border border-border p-2 text-xs">
                  <p className="font-medium">{t("技能回收依据")}</p>
                  <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap text-muted-foreground">
                    {JSON.stringify(detail.skill_links, null, 2)}
                  </pre>
                </div>
              )}
              {(detail.precheck.steps ?? []).length > 0 && (
                <div className="space-y-1">
                  <p className="font-medium">{t("预检步骤")}</p>
                  {(detail.precheck.steps ?? []).map((step, index) => (
                    <div key={`${step.label}-${index}`} className="flex items-center gap-2 text-xs" title={step.detail}>
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          step.ok ? "bg-success" : "bg-destructive",
                        )}
                        aria-hidden
                      />
                      <span>{step.label}</span>
                      <span className="text-muted-foreground">· {step.ms ?? 0}ms</span>
                    </div>
                  ))}
                </div>
              )}
              {detail.error_summary && (
                <p className="text-sm text-destructive">{detail.error_summary}</p>
              )}
              {(detail.artifacts ?? []).length > 0 && (
                <div>
                  <p className="mb-1 font-medium">
                    {fmt("本次产出文件（{0}）", (detail.artifacts ?? []).length)}
                  </p>
                  <div className="max-h-40 space-y-1 overflow-auto rounded-md border border-border p-2">
                    {(detail.artifacts ?? []).map((artifact) => (
                      <div key={artifact.path} className="flex items-center gap-2 text-xs">
                        <button
                          type="button"
                          className="min-w-0 flex-1 truncate text-left text-success-strong hover:underline"
                          title={artifact.path}
                          onClick={() => void openArtifact(detail.id, artifact.path, false)}
                        >
                          {artifact.rel || artifact.path}
                        </button>
                        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {artifact.kind === "created" ? t("新建") : t("更新")}
                        </span>
                        <button
                          type="button"
                          className="shrink-0 text-muted-foreground hover:text-foreground"
                          title={t("在文件夹中显示")}
                          aria-label={t("在文件夹中显示")}
                          onClick={() => void openArtifact(detail.id, artifact.path, true)}
                        >
                          <FolderOpen className="size-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {detail.output && (
                <div>
                  <p className="mb-1 font-medium">{t("产出")}</p>
                  <pre className="max-h-72 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {detail.output}
                  </pre>
                  {detail.output_truncated && (
                    <p className="mt-1 text-xs text-warning">{t("产出过长，仅显示尾部。")}</p>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </OverlayScrollbar>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("关闭")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RunLogDialog({
  target,
  onOpenChange,
}: {
  target: { runId: number; mode: "summary" | "full" } | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const [text, setText] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!target) return;
    setLoading(true);
    setText("");
    setError("");
    const path =
      target.mode === "full"
        ? `/loops/runs/${target.runId}/log/file`
        : `/loops/runs/${target.runId}/log`;
    apiGet<TaskDetail | FullLog>(path)
      .then((data) => {
        setText(data.output || "");
        setTruncated("truncated" in data ? data.truncated : Boolean((data as TaskDetail).output_truncated));
      })
      .catch((err) => setError(errorMessage(err, fmt)))
      .finally(() => setLoading(false));
  }, [target]);

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[820px]">
        <DialogHeader>
          <DialogTitle>
            {target?.mode === "full"
              ? fmt("完整日志 · 运行 #{0}", target.runId)
              : fmt("运行日志 · 运行 #{0}", target?.runId ?? "")}
          </DialogTitle>
        </DialogHeader>
        <OverlayScrollbar className="h-[50vh] rounded-md bg-muted/30" scrollClassName="p-2">
          {loading ? (
            <p className="text-sm text-muted-foreground">{t("加载中…")}</p>
          ) : error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : (
            <pre className="font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{text || t("（无产出）")}</pre>
          )}
        </OverlayScrollbar>
        {truncated && <p className="text-xs text-warning">{t("日志过大，仅显示前 4MB。")}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("关闭")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LoopHistoryDialog({
  loop,
  onOpenChange,
  onChanged,
}: {
  loop: LoopItem | null;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const { t, fmt, lang } = useI18n();
  const [runs, setRuns] = useState<RunList | null>(null);
  const [loading, setLoading] = useState(false);
  const [logTarget, setLogTarget] = useState<{ runId: number; mode: "summary" | "full" } | null>(null);
  const [cancelTarget, setCancelTarget] = useState<TaskItem | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const load = async () => {
    if (!loop) return;
    setLoading(true);
    try {
      setRuns(await apiGet<RunList>(`/loops/${loop.id}/runs?limit=50`));
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (loop) void load();
  }, [loop?.id]);

  const cancelRun = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      const result = await apiSend<{ cancelled: boolean }>(`/loops/runs/${cancelTarget.id}/cancel`, "POST", {});
      toast(result.cancelled ? t("已取消") : t("任务已结束，无法取消"));
      setCancelTarget(null);
      await load();
      onChanged();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <>
      <Dialog open={loop !== null} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[820px]">
          <DialogHeader>
            <DialogTitle>{fmt("运行历史 · {0}", loop?.name ?? "")}</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            {runs ? fmt("共 {0} 条（显示最近 {1} 条）", runs.total, runs.runs.length) : t("加载中…")}
          </p>
          <div className="max-h-[52vh] overflow-auto rounded-md border border-border">
            <table className="w-full table-fixed text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                  <th className="w-[12%] px-2 py-1.5 font-medium">{t("状态")}</th>
                  <th className="w-[9%] px-2 py-1.5 font-medium">{t("触发")}</th>
                  <th className="w-[7%] px-2 py-1.5 font-medium">#</th>
                  <th className="w-[16%] px-2 py-1.5 font-medium">{t("开始")}</th>
                  <th className="w-[16%] px-2 py-1.5 font-medium">{t("结束")}</th>
                  <th className="w-[9%] px-2 py-1.5 font-medium">{t("耗时")}</th>
                  <th className="w-[15%] px-2 py-1.5 font-medium">{t("错误")}</th>
                  <th className="w-[16%] px-2 py-1.5 text-right font-medium">{t("操作")}</th>
                </tr>
              </thead>
              <tbody>
                {(runs?.runs ?? []).map((run) => (
                  <tr key={run.id} className="border-b border-border last:border-0">
                    <td className="px-2 py-1.5"><TaskStatusBadge status={run.status} /></td>
                    <td className="px-2 py-1.5">{run.trigger_type === "manual" ? t("手动") : t("自动")}</td>
                    <td className="px-2 py-1.5">#{run.id}</td>
                    <td className="truncate px-2 py-1.5 text-xs text-muted-foreground" title={run.started_at}>
                      {run.started_at || "-"}
                    </td>
                    <td className="truncate px-2 py-1.5 text-xs text-muted-foreground" title={run.finished_at}>
                      {run.finished_at || "-"}
                    </td>
                    <td className="px-2 py-1.5">{formatDuration(run.duration_seconds, lang)}</td>
                    <td className="truncate px-2 py-1.5 text-xs text-destructive" title={run.error_summary}>
                      {run.error_summary || "-"}
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          className="text-xs text-success-strong hover:underline"
                          onClick={() => setLogTarget({ runId: run.id, mode: "summary" })}
                        >
                          {t("日志")}
                        </button>
                        <button
                          type="button"
                          className="text-xs text-success-strong hover:underline"
                          onClick={() => setLogTarget({ runId: run.id, mode: "full" })}
                        >
                          {t("完整")}
                        </button>
                        {["pending", "running"].includes(run.status) && (
                          <button
                            type="button"
                            className="text-xs text-destructive hover:underline"
                            onClick={() => setCancelTarget(run)}
                          >
                            {t("取消")}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {!loading && !(runs?.runs ?? []).length && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">
                      {t("还没有运行记录")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("关闭")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RunLogDialog target={logTarget} onOpenChange={(open) => { if (!open) setLogTarget(null); }} />

      <ConfirmDialog
        open={cancelTarget !== null}
        onOpenChange={(open) => { if (!open) setCancelTarget(null); }}
        title={t("取消运行")}
        description={cancelTarget ? fmt("确定取消运行 #{0}？会终止引擎进程。", cancelTarget.id) : ""}
        destructive
        busy={cancelling}
        confirmText={t("取消运行")}
        onConfirm={() => void cancelRun()}
      />
    </>
  );
}
