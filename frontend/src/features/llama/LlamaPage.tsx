import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { useDirPicker } from "@/lib/dir-picker";
import { formatBytes } from "@/features/update/logic";
import { cn } from "@/lib/utils";
import { LlamaSettings } from "./LlamaSettings";
import { LlamaWizard } from "./LlamaWizard";
import { StrataView } from "@/features/strata/StrataView";
import { SegmentedControl } from "@/components/SegmentedControl";
import type {
  ConnectInfo,
  EnginePack,
  LlamaSettings as SettingsPayload,
  LlamaStatus,
  LogLine,
  ModelsPayload,
} from "./types";

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

function CopyRow({ label, value, onCopied }: { label: string; value: string; onCopied: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2 border-b border-border py-1.5 last:border-0">
      <span className="w-28 shrink-0 text-xs text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 truncate text-xs" title={value}>
        {value || "—"}
      </code>
      <button
        type="button"
        className="shrink-0 text-xs text-success-strong hover:underline"
        onClick={async () => {
          await copyText(value);
          onCopied();
        }}
      >
        {t("复制")}
      </button>
    </div>
  );
}

function stateText(state: string, t: (text: string) => string): string {
  if (state === "running") return t("运行中");
  if (state === "starting") return t("启动中");
  if (state === "failed") return t("失败");
  return t("已停止");
}

export function LlamaPage() {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const [status, setStatus] = useState<LlamaStatus | null>(null);
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [models, setModels] = useState<ModelsPayload | null>(null);
  const [connectInfo, setConnectInfo] = useState<ConnectInfo | null>(null);
  const [packs, setPacks] = useState<EnginePack[]>([]);
  const [recommendedPackId, setRecommendedPackId] = useState("");
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [engine, setEngine] = useState<"llama" | "strata">("llama");
  const [strataStatus, setStrataStatus] = useState<{
    state: string;
    model_name?: string;
    port?: number;
  } | null>(null);
  const [dirInput, setDirInput] = useState("");
  const [integrateOpen, setIntegrateOpen] = useState(false);
  const [integrateClaude, setIntegrateClaude] = useState(true);
  const [integrateCodex, setIntegrateCodex] = useState(false);
  const [integrating, setIntegrating] = useState(false);
  const lastLogId = useRef(0);
  const logRef = useRef<HTMLPreElement>(null);
  const wasDownloading = useRef(false);

  const appendLogs = (lines: LogLine[]) => {
    if (!lines.length) return;
    lastLogId.current = Math.max(lastLogId.current, ...lines.map((line) => line.id));
    setLogs((current) => [...current, ...lines].slice(-800));
  };

  const loadAll = useCallback(async () => {
    setError("");
    try {
      const [statusData, settingsData, modelsData, connectData, packsData, logData] =
        await Promise.all([
          apiGet<LlamaStatus>("/llama/status"),
          apiGet<SettingsPayload>("/llama/settings"),
          apiGet<ModelsPayload>("/llama/models"),
          apiGet<ConnectInfo>("/llama/connect"),
          apiGet<{ packs: EnginePack[]; recommended_pack_id: string }>("/llama/engine/packs"),
          apiGet<{ lines: LogLine[] }>("/llama/logs?after_id=0"),
        ]);
      setStatus(statusData);
      setSettings(settingsData);
      setModels(modelsData);
      setConnectInfo(connectData);
      setPacks(packsData.packs);
      setRecommendedPackId(packsData.recommended_pack_id);
      wasDownloading.current = statusData.downloading;
      lastLogId.current = 0;
      setLogs([]);
      appendLogs(logData.lines);
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setLoading(false);
    }
  }, [fmt]);

  useEffect(() => {
    void loadAll();
    const timer = setInterval(async () => {
      try {
        const nextStatus = await apiGet<LlamaStatus>("/llama/status");
        setStatus(nextStatus);
        const logData = await apiGet<{ lines: LogLine[] }>(`/llama/logs?after_id=${lastLogId.current}`);
        appendLogs(logData.lines);
        if (wasDownloading.current && !nextStatus.downloading) {
          wasDownloading.current = false;
          void loadAll();
        } else {
          wasDownloading.current = nextStatus.downloading;
        }
      } catch {
        /* 轮询失败静默 */
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [loadAll]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  useEffect(() => {
    if (engine !== "strata") return;
    let cancelled = false;
    const tick = async () => {
      try {
        const data = await apiGet<{ state: string; model_name?: string; port?: number }>("/strata/status");
        if (!cancelled) setStrataStatus(data);
      } catch {
        /* 摘要轮询失败静默 */
      }
    };
    void tick();
    const timer = setInterval(tick, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [engine]);

  const start = async () => {
    try {
      await apiSend("/llama/start", "POST", {});
      toast(t("正在启动…"), { duration: 1200 });
      setTimeout(() => void loadAll(), 1000);
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const stop = async () => {
    try {
      await apiSend("/llama/stop", "POST", {});
      toast(t("已停止"), { duration: 1200 });
      setTimeout(() => void loadAll(), 600);
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const cancelDownload = async () => {
    try {
      await apiSend("/llama/engine/cancel", "POST", {});
    } catch {
      /* 取消失败由状态轮询兜底 */
    }
  };

  const addDir = async () => {
    const path = dirInput.trim() || (await pick({ title: t("选择模型文件夹") }));
    if (!path) return;
    try {
      setModels(await apiSend<ModelsPayload>("/llama/models/dirs", "POST", { path }));
      setDirInput("");
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const removeDir = async (path: string) => {
    try {
      setModels(await apiSend<ModelsPayload>("/llama/models/dirs/remove", "POST", { path }));
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const rescan = async () => {
    try {
      const next = await apiSend<ModelsPayload>("/llama/models/scan", "POST", {});
      setModels(next);
      toast(t("已重新扫描"));
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const setDefault = async (path: string) => {
    try {
      await apiSend("/llama/models/default", "POST", { path });
      toast(t("已设为默认模型"));
      const [modelsData, statusData, connectData] = await Promise.all([
        apiGet<ModelsPayload>("/llama/models"),
        apiGet<LlamaStatus>("/llama/status"),
        apiGet<ConnectInfo>("/llama/connect"),
      ]);
      setModels(modelsData);
      setStatus(statusData);
      setConnectInfo(connectData);
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const openIntegrate = () => {
    if (!status?.default_model_path) {
      toast(t("请先在模型库中设置默认模型"));
      return;
    }
    setIntegrateClaude(true);
    setIntegrateCodex(false);
    setIntegrateOpen(true);
  };

  const integrate = async () => {
    const targets = [
      integrateClaude ? "claude" : "",
      integrateCodex ? "codex" : "",
    ].filter(Boolean);
    if (!targets.length) {
      toast(t("请至少选择一个应用"));
      return;
    }
    setIntegrating(true);
    try {
      const result = await apiSend<{ activated: boolean }>("/llama/integrate", "POST", {
        targets: targets.join(","),
        activate: false,
      });
      toast(
        result.activated
          ? t("已创建并切换")
          : t("已创建配置方案，请到「配置方案」页切换生效"),
        { duration: 2500 },
      );
      setIntegrateOpen(false);
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setIntegrating(false);
    }
  };

  const copied = () => toast(t("已复制"), { duration: 1200 });
  const state = status?.state ?? "stopped";
  const canStart = state !== "running" && state !== "starting";
  const canStop = state === "running" || state === "starting";
  const activeSummary = engine === "strata"
    ? strataStatus
      ? { state: strataStatus.state, model: strataStatus.model_name || "", port: strataStatus.port }
      : null
    : status
      ? { state: status.state, model: status.default_model_name || "", port: status.port }
      : null;
  const download = status?.download_progress;
  const downloadPercent = download?.total_bytes
    ? Math.min(100, Math.round((download.received_bytes / download.total_bytes) * 100))
    : 0;

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-border bg-card px-3 py-2 shadow-sm">
        <SegmentedControl
          kind="tabs"
          size="md"
          ariaLabel={t("推理引擎")}
          value={engine}
          options={[
            { value: "llama", label: "llama.cpp" },
            { value: "strata", label: "Strata" },
          ]}
          onChange={setEngine}
        />
        {activeSummary && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  activeSummary.state === "running" && "bg-success",
                  activeSummary.state === "starting" && "bg-warning",
                  activeSummary.state === "failed" && "bg-destructive",
                  activeSummary.state !== "running" && activeSummary.state !== "starting"
                    && activeSummary.state !== "failed" && "bg-muted-foreground/50",
                )}
                aria-hidden
              />
              {stateText(activeSummary.state, t)}
            </span>
            <span className="text-sm font-medium text-foreground">
              {activeSummary.model || t("未设置模型")}
            </span>
            <span>{fmt("端口 {0}", activeSummary.port ?? "—")}</span>
          </div>
        )}
      </section>
      {engine === "strata" ? <StrataView /> : (
      <>
      {status && !status.wizard_done && (
        <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
          <h2 className="text-sm font-semibold">{t("本地大模型推理控制台")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("按向导完成引擎、模型目录、默认模型与服务端口配置。")}
          </p>
          <Button type="button" size="sm" className="mt-3" onClick={() => setWizardOpen(true)}>
            {t("运行首次配置向导")}
          </Button>
        </section>
      )}

      {loading ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("加载中…")}
        </div>
      ) : error ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-destructive">
          {error}
        </div>
      ) : status ? (
        <>
          <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-medium",
                  state === "running" && "bg-accent text-accent-foreground",
                  state === "starting" && "bg-warning/10 text-warning",
                  state === "failed" && "bg-destructive/10 text-destructive",
                  state === "stopped" && "bg-muted text-muted-foreground",
                )}
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    state === "running" && "bg-success",
                    state === "starting" && "bg-warning",
                    state === "failed" && "bg-destructive",
                    state === "stopped" && "bg-muted-foreground/50",
                  )}
                  aria-hidden
                />
                {stateText(state, t)}
              </span>
              <span className="text-sm font-semibold">
                {status.default_model_name || t("未设置默认模型")}
              </span>
              <span className="text-xs text-muted-foreground">
                {fmt("端口 {0}", status.port)} · {status.host === "0.0.0.0" ? t("局域网开放") : t("仅本机")}
              </span>
              <span
                className="text-xs text-muted-foreground"
                title={status.engine_dir}
              >
                {status.engine_present
                  ? fmt("引擎 {0}", status.engine_backend_label || t("就绪"))
                  : t("引擎缺失")}
              </span>
              <span className="flex-1" />
              <button
                type="button"
                className="text-xs text-success-strong hover:underline"
                onClick={() => setWizardOpen(true)}
              >
                {t("配置向导")}
              </button>
              <Button type="button" size="sm" onClick={() => void start()} disabled={!canStart}>
                {t("启动服务")}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => void stop()} disabled={!canStop}>
                {t("停止服务")}
              </Button>
            </div>
          </section>

          {status.downloading && download && (
            <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{t("引擎下载")}</span>
                <span className="text-xs text-muted-foreground">
                  {download.stage}
                  {download.total_bytes
                    ? ` · ${formatBytes(download.received_bytes)} / ${formatBytes(download.total_bytes)}`
                    : ""}
                </span>
                <span className="flex-1" />
                <Button type="button" size="xs" variant="outline" onClick={() => void cancelDownload()}>
                  {t("取消下载")}
                </Button>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-success transition-[width]"
                  style={{ width: `${downloadPercent}%` }}
                />
              </div>
            </section>
          )}

          <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">{t("模型库")}</h2>
              <span className="flex-1" />
              <Button type="button" size="xs" variant="outline" onClick={() => void rescan()}>
                {t("重新扫描")}
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input
                value={dirInput}
                placeholder={t("输入模型文件夹路径")}
                onChange={(event) => setDirInput(event.target.value)}
              />
              <Button type="button" size="sm" variant="outline" onClick={() => void addDir()}>
                {t("添加目录")}
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {(models?.dirs ?? []).map((dir) => (
                <span key={dir} className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1 text-xs">
                  <span className="max-w-72 truncate" title={dir}>{dir}</span>
                  <button
                    type="button"
                    className="text-destructive"
                    aria-label={fmt("移除 {0}", dir)}
                    onClick={() => void removeDir(dir)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-2 overflow-hidden rounded-md border border-border">
              <table className="w-full table-fixed text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                    <th className="w-[34%] px-2 py-1.5 font-medium">{t("文件")}</th>
                    <th className="w-[12%] px-2 py-1.5 font-medium">{t("大小")}</th>
                    <th className="w-[12%] px-2 py-1.5 font-medium">{t("量化")}</th>
                    <th className="w-[14%] px-2 py-1.5 font-medium">{t("原生上下文")}</th>
                    <th className="w-[10%] px-2 py-1.5 font-medium">MTP</th>
                    <th className="w-[18%] px-2 py-1.5 text-right font-medium">{t("操作")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(models?.models ?? []).map((model) => (
                    <tr key={model.file_path} className={cn("border-b border-border last:border-0", !model.ok && "text-muted-foreground")}>
                      <td className="truncate px-2 py-1.5" title={model.file_path}>
                        {baseName(model.file_path)}
                      </td>
                      <td className="px-2 py-1.5">{model.size_gb} GB</td>
                      <td className="px-2 py-1.5">{model.quant_label || "-"}</td>
                      <td className="px-2 py-1.5">
                        {model.native_context ? `${Math.round(model.native_context / 1024)}k` : "-"}
                      </td>
                      <td className="px-2 py-1.5">{model.has_nextn_tensors ? t("支持") : "-"}</td>
                      <td className="px-2 py-1.5 text-right">
                        {model.is_default ? (
                          <span className="text-xs text-success-strong">{t("默认")}</span>
                        ) : model.ok ? (
                          <button
                            type="button"
                            className="text-xs text-success-strong hover:underline"
                            onClick={() => void setDefault(model.file_path)}
                          >
                            {t("设为默认")}
                          </button>
                        ) : (
                          <span className="text-xs" title={model.error}>{t("解析失败")}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!(models?.models ?? []).length && (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                        {(models?.dirs ?? []).length
                          ? t("所选目录下没有找到可用的 .gguf 模型文件")
                          : t("尚未添加模型目录")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {settings && (
            <LlamaSettings
              settings={settings}
              status={status}
              packs={packs}
              recommendedPackId={recommendedPackId}
              onSaved={loadAll}
            />
          )}

          {connectInfo && (
            <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold">{t("接入信息")}</h2>
                <span className="flex-1" />
                <Button type="button" size="xs" onClick={openIntegrate}>
                  {t("接入配置方案")}
                </Button>
              </div>
              <div className="mt-2">
                <CopyRow label="Base URL" value={`${connectInfo.base_url}/v1`} onCopied={copied} />
                <CopyRow label="Chat Completions" value={connectInfo.chat_url} onCopied={copied} />
                <CopyRow label={t("决策模型端点")} value={connectInfo.systemone_url} onCopied={copied} />
                <CopyRow label={t("模型名")} value={connectInfo.model} onCopied={copied} />
                <CopyRow
                  label={t("局域网地址")}
                  value={connectInfo.lan_base_url || t("未开放（在推理设置里切换监听为 0.0.0.0）")}
                  onCopied={copied}
                />
              </div>
              <div className="mt-3 space-y-2">
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">curl</span>
                    <button type="button" className="text-xs text-success-strong hover:underline" onClick={async () => { await copyText(connectInfo.curl_example); copied(); }}>
                      {t("复制")}
                    </button>
                  </div>
                  <pre className="overflow-auto rounded-md bg-muted/40 p-2 font-mono text-xs">
                    {connectInfo.curl_example}
                  </pre>
                </div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">openai SDK (Python)</span>
                    <button type="button" className="text-xs text-success-strong hover:underline" onClick={async () => { await copyText(connectInfo.sdk_example); copied(); }}>
                      {t("复制")}
                    </button>
                  </div>
                  <pre className="overflow-auto rounded-md bg-muted/40 p-2 font-mono text-xs">
                    {connectInfo.sdk_example}
                  </pre>
                </div>
              </div>
            </section>
          )}

          <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
            <h2 className="text-sm font-semibold">{t("运行日志")}</h2>
            <pre
              ref={logRef}
              className="mt-2 max-h-56 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap"
            >
              {logs.length ? logs.map((line) => line.text).join("\n") : t("暂无日志")}
            </pre>
          </section>
        </>
      ) : null}

      <LlamaWizard open={wizardOpen} onOpenChange={setWizardOpen} onDone={() => void loadAll()} />

      <Dialog open={integrateOpen} onOpenChange={setIntegrateOpen}>
        <DialogContent showCloseButton={false} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t("接入配置方案")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">
              {t("将创建（或复用）「本地 llama-server」供应商与配置方案。")}
            </p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-success"
                checked={integrateClaude}
                onChange={(event) => setIntegrateClaude(event.target.checked)}
              />
              Claude Code
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-success"
                checked={integrateCodex}
                onChange={(event) => setIntegrateCodex(event.target.checked)}
              />
              Codex
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setIntegrateOpen(false)} disabled={integrating}>
              {t("取消")}
            </Button>
            <Button type="button" onClick={() => void integrate()} disabled={integrating}>
              {t("接入")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </>
      )}
    </div>
  );
}
