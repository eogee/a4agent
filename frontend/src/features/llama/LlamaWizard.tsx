import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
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
import { pickDefaultModel, wizardSteps } from "./logic";
import type {
  EngineProgress,
  Hardware,
  ModelInfo,
  ModelsPayload,
  Preset,
  RiskInfo,
} from "./types";

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function LlamaWizard({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const [hardware, setHardware] = useState<Hardware | null>(null);
  const [modelsPayload, setModelsPayload] = useState<ModelsPayload | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [selectedPack, setSelectedPack] = useState("");
  const [offlineDir, setOfflineDir] = useState("");
  const [modelDirInput, setModelDirInput] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<EngineProgress | null>(null);
  const [error, setError] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [risk, setRisk] = useState<RiskInfo | null>(null);
  const [port, setPort] = useState(8080);
  const [startNow, setStartNow] = useState(true);
  const [saving, setSaving] = useState(false);

  const steps = hardware ? wizardSteps(hardware.engine_present) : ["hw", "dirs", "model", "port"];
  const current = steps[Math.min(stepIndex, steps.length - 1)];

  const stepLabel = (step: string) => {
    if (step === "engine") return t("获取引擎");
    if (step === "hw") return t("检测硬件");
    if (step === "dirs") return t("模型目录");
    if (step === "model") return t("默认模型");
    return t("服务端口");
  };

  const reloadModels = useCallback(async () => {
    try {
      setModelsPayload(await apiGet<ModelsPayload>("/llama/models"));
    } catch (err) {
      setError(errorMessage(err, fmt));
    }
  }, [fmt]);

  useEffect(() => {
    if (!open) return;
    setStepIndex(0);
    setSelectedPack("");
    setOfflineDir("");
    setModelDirInput("");
    setDownloading(false);
    setProgress(null);
    setError("");
    setSelectedModel("");
    setRisk(null);
    setPort(8080);
    setStartNow(true);
    setSaving(false);
    setHardware(null);
    setModelsPayload(null);
    let cancelled = false;
    Promise.all([apiGet<Hardware>("/llama/hardware"), apiGet<ModelsPayload>("/llama/models")])
      .then(([hardwareData, modelsData]) => {
        if (cancelled) return;
        setHardware(hardwareData);
        setModelsPayload(modelsData);
        setSelectedPack(hardwareData.recommended_pack_id);
        setSelectedModel(pickDefaultModel(modelsData.models));
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err, fmt));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const advance = useCallback(() => {
    setStepIndex((index) => Math.min(index + 1, steps.length - 1));
  }, [steps.length]);

  useEffect(() => {
    if (!open || !downloading) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const next = await apiGet<EngineProgress>("/llama/engine/progress");
        if (cancelled) return;
        setProgress(next);
        if (!next.running) {
          setDownloading(false);
          if (next.done) {
            advance();
          } else if (next.error) {
            setError(fmt("下载失败：{0}（可改用离线安装，或检查网络后重试）", next.error));
          }
        }
      } catch {
        /* 瞬时错误继续轮询 */
      }
    }, 400);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open, downloading, advance, fmt]);

  useEffect(() => {
    if (!open || current !== "model" || !selectedModel) return;
    let cancelled = false;
    setRisk(null);
    apiSend<RiskInfo>("/llama/models/risk", "POST", {
      path: selectedModel,
      context_tokens: hardware?.preset.context_tokens,
      kv_level: hardware?.preset.kv_level,
    })
      .then((data) => {
        if (!cancelled) setRisk(data);
      })
      .catch(() => {
        /* 风险面板失败不阻断向导 */
      });
    return () => {
      cancelled = true;
    };
  }, [open, current, selectedModel, hardware]);

  const addDir = async () => {
    const picked = modelDirInput.trim()
      ? modelDirInput.trim()
      : await pick({ title: t("选择模型文件夹") });
    if (!picked) return;
    try {
      const next = await apiSend<ModelsPayload>("/llama/models/dirs", "POST", { path: picked });
      setModelsPayload(next);
      if (!selectedModel) setSelectedModel(pickDefaultModel(next.models));
      setModelDirInput("");
      setError("");
    } catch (err) {
      setError(errorMessage(err, fmt));
    }
  };

  const removeDir = async (dir: string) => {
    try {
      const next = await apiSend<ModelsPayload>("/llama/models/dirs/remove", "POST", { path: dir });
      setModelsPayload(next);
      if (!next.models.some((model) => model.file_path === selectedModel && model.ok)) {
        setSelectedModel(pickDefaultModel(next.models));
      }
    } catch (err) {
      setError(errorMessage(err, fmt));
    }
  };

  const next = async () => {
    if (downloading) return;
    setError("");
    if (current === "engine") {
      if (selectedPack === "__skip") {
        advance();
        return;
      }
      if (selectedPack === "__offline") {
        if (!offlineDir) {
          setError(t("请选择离线引擎目录"));
          return;
        }
        try {
          await apiSend("/llama/wizard/offline", "POST", { dir: offlineDir });
          advance();
        } catch (err) {
          setError(errorMessage(err, fmt));
        }
        return;
      }
      if (!selectedPack) {
        setError(t("请选择一个引擎包。"));
        return;
      }
      try {
        setProgress(null);
        setDownloading(true);
        await apiSend("/llama/engine/download", "POST", { pack_id: selectedPack });
      } catch (err) {
        setDownloading(false);
        setError(errorMessage(err, fmt));
      }
      return;
    }
    if (current === "hw") {
      advance();
      return;
    }
    if (current === "dirs") {
      if (!(modelsPayload?.models ?? []).some((model) => model.ok)) {
        setError(t("所选目录中未找到有效的 .gguf 模型文件，请检查目录或添加其他目录。"));
        return;
      }
      advance();
      return;
    }
    if (current === "model") {
      if (!selectedModel) {
        setError(t("请选择一个默认模型。"));
        return;
      }
      try {
        await apiSend("/llama/models/default", "POST", { path: selectedModel });
        advance();
      } catch (err) {
        setError(errorMessage(err, fmt));
      }
      return;
    }
    // port
    if (current !== "port") return;
    if (!(port >= 1024 && port <= 65535)) {
      setError(t("端口需在 1024–65535 之间"));
      return;
    }
    setSaving(true);
    try {
      await apiSend("/llama/wizard/finish", "POST", {
        port,
        default_model_path: selectedModel,
        preset: hardware?.preset ?? null,
      });
      toast(t("配置完成"));
      onOpenChange(false);
      onDone();
      if (startNow && selectedModel) {
        setTimeout(() => {
          void apiSend("/llama/start", "POST", {}).catch(() => undefined);
        }, 500);
      }
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setSaving(false);
    }
  };

  const validModels = (modelsPayload?.models ?? []).filter((model) => model.ok);
  const percent = progress?.total_bytes
    ? Math.min(100, Math.round((progress.received_bytes / progress.total_bytes) * 100))
    : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[780px]">
        <DialogHeader>
          <DialogTitle>{t("a4agent 本地模型 · 首次配置向导")}</DialogTitle>
          <p className="text-xs text-muted-foreground">
            {fmt("步骤 {0}/{1} · {2}", stepIndex + 1, steps.length, stepLabel(current))}
          </p>
        </DialogHeader>

        {!hardware ? (
          <div className={error ? "py-10 text-center text-sm text-destructive" : "py-10 text-center text-sm text-muted-foreground"}>
            {error || t("加载中…")}
          </div>
        ) : (
          <OverlayScrollbar className="max-h-[58vh]" scrollClassName="pr-1">
            <div className="space-y-3 text-sm">
              {current === "engine" && (
                <div className="space-y-2">
                  {hardware.packs.map((pack) => (
                    <label
                      key={pack.id}
                      className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2 hover:bg-muted/40"
                    >
                      <input
                        type="radio"
                        name="wizard-pack"
                        className="mt-0.5 size-3.5 accent-success"
                        checked={selectedPack === pack.id}
                        onChange={() => setSelectedPack(pack.id)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{pack.label}</span>
                        {pack.id === hardware.recommended_pack_id && (
                          <span className="ml-1 rounded bg-accent px-1.5 py-0.5 text-[11px] text-accent-foreground">
                            {t("推荐")}
                          </span>
                        )}
                        <span className="ml-1 text-xs text-muted-foreground">— {fmt("约 {0}", pack.size_label)}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">{pack.note}</span>
                        {pack.target_dir && (
                          <span className="mt-0.5 block text-[11px] text-muted-foreground">
                            {fmt("装到 {0}", pack.target_dir)}
                          </span>
                        )}
                      </span>
                    </label>
                  ))}
                  <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border p-2 hover:bg-muted/40">
                    <input
                      type="radio"
                      name="wizard-pack"
                      className="size-3.5 accent-success"
                      checked={selectedPack === "__offline"}
                      onChange={() => setSelectedPack("__offline")}
                    />
                    <span className="flex-1">{t("离线安装（选择已下载的引擎目录）")}</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={async (event) => {
                        event.preventDefault();
                        const picked = await pick({ title: t("选择离线引擎目录") });
                        if (picked) setOfflineDir(picked);
                      }}
                    >
                      {t("选择目录")}
                    </Button>
                    <span className="max-w-48 truncate text-xs text-muted-foreground" title={offlineDir}>
                      {offlineDir || t("未选择")}
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border p-2 hover:bg-muted/40">
                    <input
                      type="radio"
                      name="wizard-pack"
                      className="size-3.5 accent-success"
                      checked={selectedPack === "__skip"}
                      onChange={() => setSelectedPack("__skip")}
                    />
                    <span>{t("跳过（稍后再安装引擎）")}</span>
                  </label>
                  {(downloading || progress) && (
                    <div className="space-y-1 rounded-md border border-border p-2">
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-success transition-[width]"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {downloading
                          ? `${progress?.stage || t("准备中…")}${
                              progress?.total_bytes
                                ? ` · ${formatBytes(progress.received_bytes)} / ${formatBytes(progress.total_bytes)}`
                                : ""
                            }`
                          : progress?.error || ""}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {current === "hw" && (
                <div className="space-y-2">
                  {hardware.gpus.length ? (
                    hardware.gpus.map((gpu) => (
                      <div key={`${gpu.vendor}-${gpu.name}`} className="rounded-md border border-border p-2">
                        <span className="font-medium">
                          [{gpu.vendor}] {gpu.name}
                        </span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {fmt("显存 {0} GB", gpu.vram_gb)}
                          {gpu.driver_version ? ` · ${fmt("驱动 {0}", gpu.driver_version)}` : ""}
                        </span>
                      </div>
                    ))
                  ) : (
                    <p className="text-muted-foreground">
                      {t("未检测到独立显卡（将以 CPU 模式运行，速度受限）")}
                    </p>
                  )}
                  <div className="rounded-md border border-border p-2">
                    <p className="font-medium">
                      {t("预设档位")}：{hardware.preset.label}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {fmt("上下文 {0} tokens · KV 缓存 {1}", hardware.preset.context_tokens, hardware.preset.kv_level)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">{hardware.preset.note}</p>
                  </div>
                </div>
              )}

              {current === "dirs" && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={modelDirInput}
                      placeholder={t("输入模型文件夹路径")}
                      onChange={(event) => setModelDirInput(event.target.value)}
                    />
                    <Button type="button" size="sm" variant="outline" onClick={() => void addDir()}>
                      {t("添加目录")}
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(modelsPayload?.dirs ?? []).map((dir) => (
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
                  <div className="max-h-44 overflow-auto rounded-md border border-border">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                          <th className="px-2 py-1.5">{t("文件")}</th>
                          <th className="px-2 py-1.5">{t("大小")}</th>
                          <th className="px-2 py-1.5">{t("量化")}</th>
                          <th className="px-2 py-1.5">{t("状态")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(modelsPayload?.models ?? []).map((model) => (
                          <tr key={model.file_path} className="border-b border-border last:border-0">
                            <td className="max-w-72 truncate px-2 py-1.5" title={model.file_path}>
                              {baseName(model.file_path)}
                            </td>
                            <td className="px-2 py-1.5">{model.size_gb} GB</td>
                            <td className="px-2 py-1.5">{model.quant_label || "-"}</td>
                            <td className={model.ok ? "px-2 py-1.5" : "px-2 py-1.5 text-destructive"}>
                              {model.ok ? t("可用") : model.error}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {current === "model" && (
                <div className="space-y-2">
                  <select
                    value={selectedModel}
                    onChange={(event) => setSelectedModel(event.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/35"
                  >
                    <option value="">{t("请选择默认模型")}</option>
                    {validModels.map((model) => (
                      <option key={model.file_path} value={model.file_path}>
                        {baseName(model.file_path)}
                      </option>
                    ))}
                  </select>
                  {risk && (
                    <div className="rounded-md border border-border p-2 text-xs">
                      <p>{fmt("文件：{0}", baseName(risk.model.file_path))}</p>
                      <p>
                        {fmt("架构：{0} · 层数 {1} · 量化 {2}", risk.model.arch || "-", risk.model.layers, risk.model.quant_label || "-")}
                      </p>
                      <p>
                        {fmt("原生上下文：{0} · MTP：{1}", risk.model.native_context ? Math.round(risk.model.native_context / 1024) + "k" : "-", risk.model.has_nextn_tensors ? "✓" : "-")}
                      </p>
                      {risk.risk && <p className="mt-1 text-warning">{risk.risk}</p>}
                    </div>
                  )}
                </div>
              )}

              {current === "port" && (
                <div className="space-y-2">
                  <label className="block text-sm font-medium" htmlFor="wizard-port">{t("服务端口")}</label>
                  <Input
                    id="wizard-port"
                    type="number"
                    min={1024}
                    max={65535}
                    value={port}
                    onChange={(event) => setPort(Number(event.target.value) || 0)}
                  />
                  <p className="text-xs text-muted-foreground">
                    {fmt("默认模型：{0}", selectedModel ? baseName(selectedModel) : "-")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {fmt("推理预设：{0} · 上下文 {1} tokens · KV {2}", hardware.preset.label, hardware.preset.context_tokens, hardware.preset.kv_level)}
                  </p>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-success"
                      checked={startNow}
                      onChange={(event) => setStartNow(event.target.checked)}
                    />
                    {t("完成后立即启动服务")}
                  </label>
                </div>
              )}

              {error && <p className="text-sm text-destructive">{error}</p>}
            </div>
          </OverlayScrollbar>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={stepIndex === 0 || downloading || saving}
            onClick={() => setStepIndex((index) => Math.max(0, index - 1))}
          >
            {t("< 上一步")}
          </Button>
          <Button type="button" onClick={() => void next()} disabled={!hardware || downloading || saving}>
            {stepIndex >= steps.length - 1 ? t("完成") : t("下一步 >")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
