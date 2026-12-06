import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { formatBytes } from "@/features/update/logic";
import {
  hasPreviousGeneration,
  packageMinDriver,
  packageSizeLabel,
  packageVersion,
  progressPercent,
} from "./logic";
import type {
  StrataComponents,
  StrataProgress,
  StrataStatus,
  StrataUpdateCheck,
} from "./types";

export function StrataUpdateCard({
  status,
  components,
  update,
  progress,
  checking,
  applying,
  feedUrl,
  onCheck,
  onApply,
  onRollback,
}: {
  status: StrataStatus;
  components: StrataComponents | null;
  update: StrataUpdateCheck | null;
  progress: StrataProgress | null;
  checking: boolean;
  applying: boolean;
  feedUrl: string;
  onCheck: () => void;
  onApply: () => void;
  onRollback: () => void;
}) {
  const { t, fmt } = useI18n();
  const shownProgress = progress ?? status.download_progress;
  const downloading = applying || status.downloading || shownProgress?.running === true;
  const percent = shownProgress
    ? progressPercent(shownProgress.received_bytes, shownProgress.total_bytes)
    : 0;
  const canUpdate = update?.update_available === true && update.can_update !== false;
  const rollbackable = hasPreviousGeneration(components);
  const updateAvailable = canUpdate || status.update_available === true;
  const latestControl = packageVersion(update?.latest?.control) || "";
  const latestEngine = packageVersion(update?.latest?.engine) || "";
  const latestControlSize = packageSizeLabel(update?.latest?.control);
  const latestEngineSize = packageSizeLabel(update?.latest?.engine);
  const latestDriver =
    packageMinDriver(update?.latest?.engine) || packageMinDriver(update?.latest?.control);
  const currentControl = status.control_version || components?.control?.active || "";
  const currentEngine = status.engine_version || components?.engine?.active || "";

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{t("引擎与 Control 版本")}</h2>
        {updateAvailable && (
          <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning">
            {t("有新版本")}
          </span>
        )}
        <span className="text-xs text-muted-foreground">
          {update?.checked_at
            ? fmt("上次检查 {0}", update.checked_at)
            : update?.error
              ? t("检查未成功")
              : t("尚未检查更新")}
        </span>
        <span className="flex-1" />
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onCheck}
          disabled={checking || applying}
        >
          {checking ? t("检查中…") : t("检查更新")}
        </Button>
        <Button type="button" size="sm" onClick={onApply} disabled={!canUpdate || applying}>
          {t("升级")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onRollback}
          disabled={!rollbackable || applying}
          title={rollbackable ? "" : t("没有可回滚的上一代版本")}
        >
          {t("回滚")}
        </Button>
      </div>

      <div className="mt-3 overflow-hidden rounded-md border border-border">
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
              <th className="w-[28%] px-3 py-1.5 font-medium">{t("组件")}</th>
              <th className="w-[32%] px-3 py-1.5 font-medium">{t("当前版本")}</th>
              <th className="w-[40%] px-3 py-1.5 font-medium">{t("最新版本")}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border">
              <td className="px-3 py-2 font-medium">Control</td>
              <td className="truncate px-3 py-2" title={currentControl}>
                {currentControl || t("未安装")}
              </td>
              <td className="px-3 py-2">
                <span>{latestControl || "—"}</span>
                {latestControl && latestControlSize ? (
                  <span className="ml-2 text-xs text-muted-foreground">{latestControlSize}</span>
                ) : null}
              </td>
            </tr>
            <tr>
              <td className="px-3 py-2 font-medium">{t("推理引擎（q4_lite）")}</td>
              <td className="truncate px-3 py-2" title={currentEngine}>
                {currentEngine || t("未安装")}
              </td>
              <td className="px-3 py-2">
                <span>{latestEngine || "—"}</span>
                {latestEngine && (latestEngineSize || latestDriver) ? (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {latestEngineSize}
                    {latestEngineSize && latestDriver ? " · " : ""}
                    {latestDriver ? fmt("驱动要求 {0}", latestDriver) : ""}
                  </span>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="min-w-0 truncate" title={feedUrl}>
          {fmt("更新源 {0}", feedUrl || t("官方发布源"))}
        </span>
        <span>
          {fmt("Control 已安装 {0} 个版本", components?.control?.installed?.length ?? 0)}
        </span>
        <span>
          {fmt("引擎已安装 {0} 个版本", components?.engine?.installed?.length ?? 0)}
        </span>
      </div>

      {downloading && shownProgress && (
        <div className="mt-3 rounded-md border border-border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium">{t("正在准备新版本")}</span>
            <span className="text-muted-foreground">{shownProgress.stage}</span>
            <span className="text-muted-foreground">
              {shownProgress.total_bytes
                ? `${formatBytes(shownProgress.received_bytes)} / ${formatBytes(shownProgress.total_bytes)}`
                : formatBytes(shownProgress.received_bytes)}
            </span>
            <span className="flex-1" />
            <span className="text-muted-foreground">{percent}%</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-success transition-[width]"
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {t("下载校验完成后会先用当前运行配置试启动，验证通过才切换新版本")}
          </p>
        </div>
      )}

      {shownProgress?.error && (
        <div className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <p className="font-medium">{t("更新未完成，已保留当前版本")}</p>
          <p className="mt-1 break-all whitespace-pre-wrap">{shownProgress.error}</p>
        </div>
      )}

      {update?.error && (
        <div className="mt-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          <p className="font-medium">{update.block_reason || t("检查更新失败")}</p>
          <p className="mt-1 break-all whitespace-pre-wrap">{update.error}</p>
        </div>
      )}

      {update && !update.can_update && update.block_reason && !update.error && (
        <div className="mt-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          {fmt("当前暂不可升级：{0}", update.block_reason)}
        </div>
      )}

      {!downloading && !shownProgress?.error && (
        <p className="mt-2 text-xs text-muted-foreground">
          {t("升级与回滚都会先试启动验证，失败不动现有版本；仅保留上一代用于回滚。")}
        </p>
      )}
    </section>
  );
}
