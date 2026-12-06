import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { SegmentedControl } from "@/components/SegmentedControl";
import { useI18n } from "@/i18n";
import { ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { useDirPicker } from "@/lib/dir-picker";
import { isRunning, runConfigEntries } from "./logic";
import type {
  StrataAdoptResult,
  StrataConfig,
  StrataConfigSavePayload,
  StrataManagedConfig,
  StrataStatus,
} from "./types";

const RUN_CONFIG_LABELS: Record<string, string> = {
  max_context: "上下文上限",
  prefill: "预填充长度",
  kv: "KV 精度",
  spec: "投机解码步数",
  mtp: "MTP 加速",
  vram_reserve_mib: "显存预留（MiB）",
  parallel: "并行请求数",
  expert_cache: "专家缓存",
  vision: "视觉输入",
};

interface Draft {
  mode: "managed" | "file";
  port: number;
  host: string;
  run_config_path: string;
  auto_restart_on_crash: boolean;
  proxy: string;
  managed: StrataManagedConfig;
}

function initialDraft(config: StrataConfig): Draft {
  return {
    mode: config.mode ?? "managed",
    port: config.port,
    host: config.host,
    run_config_path: config.run_config_path,
    auto_restart_on_crash: config.run.auto_restart_on_crash,
    proxy: config.update?.proxy ?? "",
    managed: { ...config.managed },
  };
}

export function StrataSettings({
  config,
  status,
  onSave,
  onValidate,
}: {
  config: StrataConfig;
  status: StrataStatus;
  onSave: (payload: StrataConfigSavePayload) => Promise<void>;
  onValidate: (runConfigPath: string) => Promise<StrataAdoptResult>;
}) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const [draft, setDraft] = useState<Draft>(initialDraft(config));
  const [saving, setSaving] = useState(false);
  const [validating, setValidating] = useState(false);

  useEffect(() => {
    setDraft(initialDraft(config));
  }, [config]);

  const locked = isRunning(status.state);
  const entries = runConfigEntries(status.run_config_summary ?? config.run_config_summary);

  const patchManaged = (patch: Partial<StrataManagedConfig>) =>
    setDraft((current) => ({
      ...current,
      managed: { ...current.managed, ...patch },
    }));

  const browseFile = async (setter: (value: string) => void) => {
    const pickFile = window.pywebview?.api?.select_file;
    if (typeof pickFile !== "function") {
      toast(t("浏览器模式下请手动粘贴文件路径"));
      return;
    }
    try {
      const picked = await pickFile();
      if (picked) setter(picked);
    } catch {
      toast(t("浏览器模式下请手动粘贴文件路径"));
    }
  };

  const browseRunConfig = () => browseFile((picked) =>
    setDraft((current) => ({ ...current, run_config_path: picked })));

  const browseModelDir = async () => {
    try {
      const picked = await pick({ title: t("选择模型文件夹") });
      if (picked) patchManaged({ model_dir: picked });
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const validate = async () => {
    const path = draft.run_config_path.trim();
    if (!path) {
      toast(t("请先填写运行配置文件路径"));
      return;
    }
    setValidating(true);
    try {
      const result = await onValidate(path);
      if (result.missing?.length) {
        toast(fmt("校验未通过：缺少 {0} 个制品文件", result.missing.length));
      } else {
        toast(fmt("校验通过：模型 {0}", result.model_name || t("未命名")));
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        toast(t("校验未通过：运行配置引用的制品存在缺失"));
      } else {
        toast(errorMessage(error, fmt));
      }
    } finally {
      setValidating(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await onSave({
        port: draft.port || 8080,
        host: draft.host,
        mode: draft.mode,
        managed: draft.mode === "managed" ? draft.managed : undefined,
        run_config_path:
          draft.mode === "file" ? draft.run_config_path.trim() : undefined,
        update: { proxy: draft.proxy.trim() },
        run: { auto_restart_on_crash: draft.auto_restart_on_crash },
      });
      toast(t("设置已保存"), { duration: 1800 });
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{t("推理设置")}</h2>
        {locked && (
          <span className="text-xs text-muted-foreground">
            {t("服务运行中：端口与监听地址需停止服务后修改")}
          </span>
        )}
      </div>

      <div className="mt-3">
        <SegmentedControl
          value={draft.mode}
          options={[
            { value: "managed", label: t("托管参数") },
            { value: "file", label: t("自定义配置文件") },
          ]}
          onChange={(mode) => setDraft((current) => ({ ...current, mode }))}
        />
        <p className="mt-1.5 text-xs text-muted-foreground">
          {draft.mode === "managed"
            ? t("由 a4agent 按以上参数生成并托管运行配置，无需手选 JSON 文件。")
            : t("高级模式：直接选择官方 serve 格式的运行配置文件。")}
        </p>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="space-y-1 sm:col-span-2">
          <span className="text-sm font-medium">{t("监听地址")}</span>
          <SegmentedControl
            value={draft.host}
            options={[
              { value: "127.0.0.1", label: t("仅本机 127.0.0.1"), disabled: locked },
              { value: "0.0.0.0", label: t("局域网开放 0.0.0.0"), disabled: locked },
            ]}
            onChange={(host) => setDraft((current) => ({ ...current, host }))}
          />
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="strata-port">
            {t("端口")}
          </label>
          <Input
            id="strata-port"
            type="number"
            min={1024}
            max={65535}
            disabled={locked}
            value={draft.port}
            onChange={(event) =>
              setDraft((current) => ({ ...current, port: Number(event.target.value) }))
            }
          />
        </div>

        <label className="flex items-center gap-2 text-sm sm:col-span-2 lg:col-span-3">
          <Switch
            checked={draft.auto_restart_on_crash}
            onCheckedChange={(checked) =>
              setDraft((current) => ({ ...current, auto_restart_on_crash: checked }))
            }
            aria-label={t("服务异常退出后自动重启")}
          />
          {t("服务异常退出后自动重启")}
        </label>

        <label className="space-y-1 sm:col-span-2 lg:col-span-3">
          <span className="text-sm font-medium">{t("网络代理（更新/下载）")}</span>
          <Input
            value={draft.proxy}
            placeholder={t("留空=自动（环境变量或 Windows 系统代理）；例如 http://127.0.0.1:7897")}
            onChange={(event) =>
              setDraft((current) => ({ ...current, proxy: event.target.value }))
            }
          />
        </label>
      </div>

      {draft.mode === "managed" ? (
        <>
          <div className="mt-4 rounded-md border border-border">
            <div className="border-b border-border bg-muted/40 px-3 py-2">
              <p className="text-sm font-medium">{t("模型制品")}</p>
              <p className="text-xs text-muted-foreground">
                {t("指向模型预处理产出的目录与文件；保存后重启服务生效。")}
              </p>
            </div>
            <div className="grid gap-3 px-3 py-3 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-sm">{t("模型目录")}</span>
                <div className="flex gap-2">
                  <Input
                    value={draft.managed.model_dir}
                    placeholder="C:/models/Qwen4-35B-A3B-run"
                    onChange={(event) => patchManaged({ model_dir: event.target.value })}
                  />
                  <Button type="button" variant="outline" onClick={() => void browseModelDir()}>
                    {t("选择目录")}
                  </Button>
                </div>
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("主模型 GGUF（PLE 源）")}</span>
                <div className="flex gap-2">
                  <Input
                    value={draft.managed.ple_gguf}
                    placeholder="C:/models/…/Qwen4-35B-A3B-Q4_K_M.gguf"
                    onChange={(event) => patchManaged({ ple_gguf: event.target.value })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void browseFile((picked) => patchManaged({ ple_gguf: picked }))}
                  >
                    {t("浏览")}
                  </Button>
                </div>
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("视觉投影器 mmproj")}</span>
                <div className="flex gap-2">
                  <Input
                    value={draft.managed.mmproj}
                    placeholder="C:/models/…/mmproj-Qwen4-35B-A3B-Q8_0.gguf"
                    onChange={(event) => patchManaged({ mmproj: event.target.value })}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void browseFile((picked) => patchManaged({ mmproj: picked }))}
                  >
                    {t("浏览")}
                  </Button>
                </div>
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("模型名")}</span>
                <Input
                  value={draft.managed.model_name}
                  onChange={(event) => patchManaged({ model_name: event.target.value })}
                />
              </label>
              <div className="flex flex-wrap items-center gap-4 text-sm sm:col-span-2">
                <label className="flex items-center gap-2">
                  <Switch
                    checked={draft.managed.mtp}
                    onCheckedChange={(checked) => patchManaged({ mtp: checked })}
                    aria-label={t("MTP 加速")}
                  />
                  {t("MTP 加速")}
                </label>
                <label className="flex items-center gap-2">
                  <Switch
                    checked={draft.managed.vision}
                    onCheckedChange={(checked) => patchManaged({ vision: checked })}
                    aria-label={t("视觉输入")}
                  />
                  {t("视觉输入")}
                </label>
              </div>
            </div>
          </div>

          <div className="mt-3 rounded-md border border-border">
            <div className="border-b border-border bg-muted/40 px-3 py-2">
              <p className="text-sm font-medium">{t("推理参数")}</p>
            </div>
            <div className="grid gap-3 px-3 py-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="space-y-1">
                <span className="text-sm">{t("上下文上限")}</span>
                <Input
                  type="number" min={4096} max={1048576} step={1024}
                  value={draft.managed.max_context}
                  onChange={(event) => patchManaged({ max_context: Number(event.target.value) })}
                />
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("KV 精度")}</span>
                <Select
                  value={draft.managed.kv}
                  onChange={(kv) => patchManaged({ kv })}
                  options={[
                    { value: "fp16", label: "fp16" },
                    { value: "int8", label: "int8" },
                  ]}
                />
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("投机解码步数")}</span>
                <Input
                  type="number" min={0} max={8}
                  value={draft.managed.spec}
                  onChange={(event) => patchManaged({ spec: Number(event.target.value) })}
                />
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("预填充长度")}</span>
                <Input
                  type="number" min={256} max={32768} step={256}
                  value={draft.managed.prefill}
                  onChange={(event) => patchManaged({ prefill: Number(event.target.value) })}
                />
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("显存预留（MiB）")}</span>
                <Input
                  type="number" min={0} max={4096} step={128}
                  value={draft.managed.vram_reserve_mib}
                  onChange={(event) => patchManaged({ vram_reserve_mib: Number(event.target.value) })}
                />
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("并行请求数")}</span>
                <Input
                  type="number" min={1} max={8}
                  value={draft.managed.parallel}
                  onChange={(event) => patchManaged({ parallel: Number(event.target.value) })}
                />
              </label>
              <label className="space-y-1">
                <span className="text-sm">{t("专家缓存")}</span>
                <Input
                  value={draft.managed.expert_cache}
                  onChange={(event) => patchManaged({ expert_cache: event.target.value })}
                />
              </label>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="mt-3 space-y-1">
            <label className="text-sm font-medium" htmlFor="strata-run-config">
              {t("运行配置文件")}
            </label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="strata-run-config"
                className="min-w-56 flex-1"
                value={draft.run_config_path}
                placeholder={t("官方 serve 格式的运行配置，例如 strata-qwen4-official.json")}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, run_config_path: event.target.value }))
                }
              />
              <Button type="button" variant="outline" onClick={() => void browseRunConfig()}>
                {t("浏览")}
              </Button>
              <Button type="button" variant="outline" disabled={validating} onClick={() => void validate()}>
                {validating ? t("校验中…") : t("校验配置")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("a4agent 只读取该文件，不会改写其中的模型与推理参数。")}
            </p>
          </div>

          <div className="mt-4 rounded-md border border-border">
            <div className="border-b border-border bg-muted/40 px-3 py-2">
              <p className="text-sm font-medium">{t("运行参数（只读）")}</p>
              <p className="text-xs text-muted-foreground">
                {t("以下参数来自运行配置文件，改名或调参请直接编辑该文件后重启服务。")}
              </p>
            </div>
            <div className="grid gap-x-4 gap-y-1.5 px-3 py-2 sm:grid-cols-2 lg:grid-cols-3">
              {entries.length ? (
                entries.map(([key, value]) => (
                  <div key={key} className="flex min-w-0 items-center justify-between gap-2 text-sm">
                    <span className="shrink-0 text-muted-foreground">
                      {t(RUN_CONFIG_LABELS[key] ?? key)}
                    </span>
                    <span className="min-w-0 truncate font-mono text-xs" title={value}>
                      {value}
                    </span>
                  </div>
                ))
              ) : (
                <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-3">
                  {t("暂未读取到运行参数，启动服务后或重新保存设置可刷新。")}
                </p>
              )}
            </div>
            <div className="border-t border-border px-3 py-2">
              <span className="text-xs text-muted-foreground">{t("配置文件路径")}</span>
              <code className="ml-2 break-all font-mono text-xs" title={draft.run_config_path}>
                {draft.run_config_path || t("未设置")}
              </code>
            </div>
          </div>
        </>
      )}

      <div className="mt-4 flex justify-end">
        <Button type="button" onClick={() => void save()} disabled={saving}>
          {t("保存设置")}
        </Button>
      </div>
    </section>
  );
}

