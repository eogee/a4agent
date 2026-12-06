import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { errorMessage } from "@/lib/errors";
import { formatBytes } from "@/features/update/logic";
import { strataApi } from "./api";
import {
  packageMinDriver,
  packageSizeBytes,
  packageSizeLabel,
  packageVersion,
} from "./logic";
import { StrataConnectCard } from "./StrataConnectCard";
import { StrataLogPanel } from "./StrataLogPanel";
import { StrataSettings } from "./StrataSettings";
import { StrataPrepareCard } from "./StrataPrepareCard";
import { StrataStatusCard } from "./StrataStatusCard";
import { StrataUpdateCard } from "./StrataUpdateCard";
import type {
  StrataComponents,
  StrataConfig,
  StrataConfigSavePayload,
  StrataLogLine,
  StrataProgress,
  StrataStatus,
  StrataUpdateCheck,
} from "./types";

const STATUS_POLL_MS = 2000;

/** status 未带互斥信息时补一次 /conflict，避免启动按钮误放行。 */
async function withConflict(data: StrataStatus): Promise<StrataStatus> {
  if (data.conflict) return data;
  try {
    return { ...data, conflict: await strataApi.conflict() };
  } catch {
    return data;
  }
}

export function StrataView() {
  const { t, fmt } = useI18n();
  const [status, setStatus] = useState<StrataStatus | null>(null);
  const [config, setConfig] = useState<StrataConfig | null>(null);
  const [components, setComponents] = useState<StrataComponents | null>(null);
  const [logs, setLogs] = useState<StrataLogLine[]>([]);
  const [update, setUpdate] = useState<StrataUpdateCheck | null>(null);
  const [updateProgress, setUpdateProgress] = useState<StrataProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"" | "start" | "stop">("");
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [confirmKind, setConfirmKind] = useState<"" | "apply" | "rollback">("");
  const lastLogId = useRef(0);

  const appendLogs = useCallback((lines: StrataLogLine[]) => {
    if (!lines.length) return;
    lastLogId.current = Math.max(lastLogId.current, ...lines.map((line) => line.id));
    setLogs((current) => [...current, ...lines].slice(-1000));
  }, []);

  const refreshAux = useCallback(async () => {
    try {
      const [componentsData, configData] = await Promise.all([
        strataApi.components(),
        strataApi.config(),
      ]);
      setComponents(componentsData);
      setConfig(configData);
    } catch {
      /* 组件与配置读取失败不阻断主视图 */
    }
    try {
      setUpdate(await strataApi.checkUpdate(false));
    } catch {
      /* 静默查新：失败只影响版本卡信息 */
    }
  }, []);

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const statusData = await strataApi.status();
      setStatus(await withConflict(statusData));
      const logData = await strataApi.logs(0);
      lastLogId.current = 0;
      setLogs([]);
      appendLogs(logData.lines);
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setLoading(false);
    }
    void refreshAux();
  }, [appendLogs, fmt, refreshAux]);

  useEffect(() => {
    void loadAll();
    const timer = setInterval(async () => {
      try {
        const nextStatus = await strataApi.status();
        setStatus(await withConflict(nextStatus));
        const logData = await strataApi.logs(lastLogId.current);
        appendLogs(logData.lines);
      } catch {
        /* 轮询失败静默，下一轮重试 */
      }
    }, STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [appendLogs, loadAll]);

  useEffect(() => {
    const downloading = applying || status?.downloading === true;
    if (!downloading) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const next = await strataApi.updateProgress();
        if (cancelled) return;
        setUpdateProgress(next);
        if (next.running) return;
        if (!applying) return;
        setApplying(false);
        if (next.error) {
          toast(next.error, { duration: 6000 });
        } else if (next.done) {
          toast(t("更新完成"), { duration: 2500 });
          void loadAll();
        }
      } catch {
        /* 瞬时错误继续轮询 */
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 1200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [applying, status?.downloading, loadAll, t]);

  const start = async () => {
    setBusy("start");
    try {
      await strataApi.start();
      toast(t("正在启动…"), { duration: 1500 });
    } catch (err) {
      toast(errorMessage(err, fmt), { duration: 6000 });
    } finally {
      setBusy("");
      setTimeout(() => void loadAll(), 1200);
    }
  };

  const stop = async () => {
    setBusy("stop");
    try {
      await strataApi.stop();
      toast(t("已停止"), { duration: 1200 });
    } catch (err) {
      toast(errorMessage(err, fmt), { duration: 6000 });
    } finally {
      setBusy("");
      setTimeout(() => void loadAll(), 800);
    }
  };

  const checkUpdate = async (force: boolean) => {
    setChecking(true);
    try {
      const next = await strataApi.checkUpdate(force);
      setUpdate(next);
      if (!force) return;
      if (next.error) {
        toast(next.block_reason || next.error, { duration: 6000 });
      } else if (next.update_available && next.can_update !== false) {
        toast(t("发现新版本"));
      } else if (next.update_available) {
        toast(next.block_reason || t("暂不可升级"));
      } else {
        toast(t("已是最新版本"), { duration: 1800 });
      }
    } catch (err) {
      if (force) toast(errorMessage(err, fmt));
    } finally {
      setChecking(false);
    }
  };

  const applyUpdate = async () => {
    setConfirmKind("");
    setApplying(true);
    setUpdateProgress(null);
    try {
      const result = await strataApi.applyUpdate();
      if (result.ok === false) {
        setApplying(false);
        toast(result.error || t("无法开始升级"), { duration: 5000 });
        return;
      }
      toast(t("已开始下载与校验，安装前会试启动验证"), { duration: 3000 });
    } catch (err) {
      setApplying(false);
      toast(errorMessage(err, fmt), { duration: 6000 });
    }
  };

  const rollback = async () => {
    setConfirmKind("");
    setRollingBack(true);
    try {
      await strataApi.rollback();
      toast(t("已切换回上一代版本"), { duration: 2500 });
      void loadAll();
    } catch (err) {
      toast(errorMessage(err, fmt), { duration: 6000 });
    } finally {
      setRollingBack(false);
    }
  };

  const saveSettings = async (payload: StrataConfigSavePayload) => {
    await strataApi.saveConfig(payload);
    await loadAll();
  };

  const validateRunConfig = async (runConfigPath: string) => {
    return strataApi.adopt(runConfigPath);
  };

  const currentControl = update ? packageVersion(update.current?.control) : "";
  const currentEngine = update ? packageVersion(update.current?.engine) : "";
  const latestControl = update ? packageVersion(update.latest?.control) : "";
  const latestEngine = update ? packageVersion(update.latest?.engine) : "";
  const totalSizeBytes =
    packageSizeBytes(update?.latest?.control) + packageSizeBytes(update?.latest?.engine);
  const totalSize =
    totalSizeBytes > 0
      ? formatBytes(totalSizeBytes)
      : packageSizeLabel(update?.latest?.control) || packageSizeLabel(update?.latest?.engine);
  const latestDriver =
    packageMinDriver(update?.latest?.engine) || packageMinDriver(update?.latest?.control);

  return (
    <div className="space-y-4">
      {loading ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("加载中…")}
        </div>
      ) : error ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-destructive">
          <p className="break-all">{error}</p>
          <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => void loadAll()}>
            {t("重试")}
          </Button>
        </div>
      ) : status ? (
        <>
          <StrataStatusCard
            status={status}
            busy={busy}
            onStart={() => void start()}
            onStop={() => void stop()}
            onCheckUpdate={() => void checkUpdate(true)}
          />

          <StrataUpdateCard
            status={status}
            components={components}
            update={update}
            progress={updateProgress}
            checking={checking}
            applying={applying}
            feedUrl={config?.update?.feed_url ?? ""}
            onCheck={() => void checkUpdate(true)}
            onApply={() => setConfirmKind("apply")}
            onRollback={() => setConfirmKind("rollback")}
          />

          {config && (
            <StrataSettings
              config={config}
              status={status}
              onSave={saveSettings}
              onValidate={validateRunConfig}
            />
          )}

          <StrataPrepareCard onAdopted={() => void refreshAux()} />

          <StrataConnectCard status={status} />

          <StrataLogPanel lines={logs} />
        </>
      ) : null}

      <ConfirmDialog
        open={confirmKind === "apply"}
        onOpenChange={(open) => setConfirmKind(open ? "apply" : "")}
        title={t("升级引擎与 Control")}
        confirmText={t("开始升级")}
        onConfirm={() => void applyUpdate()}
      >
        <div className="space-y-1.5 text-sm">
          <p className="text-muted-foreground">
            {t("Control 与推理引擎作为同一个更新单元一起升级：")}
          </p>
          <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Control</span>
              <span className="font-mono">
                {fmt("{0} → {1}", currentControl || t("当前版本未知"), latestControl || "—")}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="text-muted-foreground">{t("推理引擎")}</span>
              <span className="font-mono">
                {fmt("{0} → {1}", currentEngine || t("当前版本未知"), latestEngine || "—")}
              </span>
            </div>
            {totalSize && (
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{t("下载体积")}</span>
                <span className="font-mono">{totalSize}</span>
              </div>
            )}
            {latestDriver && (
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{t("驱动要求")}</span>
                <span className="font-mono">{latestDriver}</span>
              </div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t("下载与校验通过后会先用当前运行配置试启动，验证通过才切换；任何一步失败都保留当前版本。")}
          </p>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmKind === "rollback"}
        onOpenChange={(open) => setConfirmKind(open ? "rollback" : "")}
        title={t("回滚到上一代版本")}
        description={t("将 Control 与推理引擎切回上一代并试启动验证，失败则保持当前版本。")}
        confirmText={t("回滚")}
        busy={rollingBack}
        onConfirm={() => void rollback()}
      />
    </div>
  );
}
