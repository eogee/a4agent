import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import type { EnginePack, LlamaSettings as SettingsPayload, LlamaStatus } from "./types";

const ENGINE_ROWS = ["auto", "cuda", "vulkan", "cpu"] as const;

function backendLabel(backend: string): string {
  if (backend === "auto") return "自动";
  if (backend === "cuda") return "CUDA";
  if (backend === "vulkan") return "Vulkan";
  return "CPU";
}

export function LlamaSettings({
  settings,
  status,
  packs,
  recommendedPackId,
  onSaved,
}: {
  settings: SettingsPayload;
  status: LlamaStatus;
  packs: EnginePack[];
  recommendedPackId: string;
  onSaved: () => Promise<void>;
}) {
  const { t, fmt } = useI18n();
  const [draft, setDraft] = useState<SettingsPayload>(settings);
  const [saving, setSaving] = useState(false);
  const [downloadingBackend, setDownloadingBackend] = useState("");

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const packForBackend = (backend: string): EnginePack | undefined => {
    if (backend === "cuda") {
      const recommended = packs.find((pack) => pack.id === recommendedPackId);
      if (recommended && (recommended.id === "cuda134" || recommended.id === "cuda124")) return recommended;
      return packs.find((pack) => pack.id === "cuda134") ?? packs.find((pack) => pack.id === "cuda124");
    }
    return packs.find((pack) => pack.id === backend);
  };

  const download = async (backend: string) => {
    const pack = packForBackend(backend);
    if (!pack) {
      toast(t("暂不可用"));
      return;
    }
    setDownloadingBackend(backend);
    try {
      await apiSend("/llama/engine/download", "POST", { pack_id: pack.id });
      toast(t("开始下载，完成后将自动切换到该引擎"), { duration: 3200 });
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setDownloadingBackend("");
    }
  };

  const patchInfer = <K extends keyof SettingsPayload["infer"]>(
    key: K,
    value: SettingsPayload["infer"][K],
  ) => setDraft((current) => ({ ...current, infer: { ...current.infer, [key]: value } }));

  const generateKey = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const key = `sk-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    patchInfer("api_key", key);
    toast(t("已生成，点击「保存设置」生效；服务运行中需重启服务加载新 Key"), { duration: 3000 });
  };

  const browseMmproj = async () => {
    const pickFile = window.pywebview?.api?.select_file;
    if (typeof pickFile !== "function") {
      toast(t("浏览器模式下请手动粘贴文件路径"));
      return;
    }
    try {
      const picked = await pickFile();
      if (picked) setDraft((current) => ({ ...current, mmproj_path: picked }));
    } catch {
      toast(t("浏览器模式下请手动粘贴文件路径"));
    }
  };

  const save = async () => {
    setSaving(true);
    const engineChanged = draft.engine_mode !== settings.engine_mode;
    try {
      await apiSend("/llama/settings", "POST", {
        engine_backend: draft.engine_mode,
        host: draft.host,
        port: draft.port || 8080,
        mmproj_path: draft.mmproj_path,
        infer: {
          context_tokens: draft.infer.context_tokens || 32768,
          kv_level: draft.infer.kv_level,
          flash_attention: draft.infer.flash_attention,
          ngl: draft.infer.ngl,
          threads: draft.infer.threads,
          mtp_steps: draft.infer.mtp_steps,
          api_key: draft.infer.api_key,
          extra_args: draft.infer.extra_args,
        },
        run: {
          auto_trim_ram: draft.run.auto_trim_ram,
        },
      });
      toast(
        engineChanged
          ? t("设置已保存，引擎切换将在重启服务后生效")
          : t("设置已保存"),
        { duration: engineChanged ? 2500 : 1800 },
      );
      await onSaved();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setSaving(false);
    }
  };

  const defaultModelName = draft.default_model_path
    ? draft.default_model_path.split(/[\\/]/).pop()
    : "";

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <h2 className="text-sm font-semibold">{t("推理设置")}</h2>

      <div className="mt-3 rounded-md border border-border">
        <div className="border-b border-border bg-muted/40 px-3 py-2">
          <p className="text-sm font-medium">{t("引擎后端")}</p>
          <p className="text-xs text-muted-foreground">
            {t("点「使用」选中后按「保存设置」生效；未安装的点「下载」，装好即自动切换")}
          </p>
        </div>
        <table className="w-full table-fixed text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="w-[16%] px-3 py-1.5 font-medium">{t("后端")}</th>
              <th className="w-[38%] px-3 py-1.5 font-medium">{t("状态")}</th>
              <th className="w-[30%] px-3 py-1.5 font-medium">{t("适配")}</th>
              <th className="w-[16%] px-3 py-1.5 text-right font-medium">{t("操作")}</th>
            </tr>
          </thead>
          <tbody>
            {ENGINE_ROWS.map((backend) => {
              const installed = backend === "auto" || status.installed_backends.includes(backend);
              const current = draft.engine_mode === backend;
              const pack = packForBackend(backend);
              const adaptation =
                backend === "auto"
                  ? t("跟随推荐")
                  : backend === "cuda"
                    ? t("NVIDIA 显卡，按驱动选择 CUDA 包")
                    : backend === "vulkan"
                      ? t("通用后端：各品牌独显/核显")
                      : t("无可用显卡时的兜底方案");
              return (
                <tr key={backend} className="border-b border-border last:border-0">
                  <td className="px-3 py-2 font-medium">{backendLabel(backend)}</td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {current ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-1.5 rounded-full bg-success" aria-hidden />
                        {t("正在使用")}
                      </span>
                    ) : installed ? (
                      t("已安装")
                    ) : (
                      t("未安装")
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">{adaptation}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end">
                      {current ? null : installed ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => setDraft((value) => ({ ...value, engine_mode: backend }))}
                        >
                          {t("使用")}
                        </Button>
                      ) : pack ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={downloadingBackend === backend}
                          onClick={() => void download(backend)}
                        >
                          {fmt("下载 {0}", pack.size_label)}
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">{t("暂不可用")}</span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="space-y-1 sm:col-span-2">
          <span className="text-sm font-medium">{t("监听地址")}</span>
          <div className="flex flex-wrap gap-4">
            <label className="inline-flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="llama-host"
                className="size-4 accent-success"
                checked={draft.host === "127.0.0.1"}
                onChange={() => setDraft((current) => ({ ...current, host: "127.0.0.1" }))}
              />
              {t("仅本机 127.0.0.1")}
            </label>
            <label className="inline-flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="llama-host"
                className="size-4 accent-success"
                checked={draft.host === "0.0.0.0"}
                onChange={() => setDraft((current) => ({ ...current, host: "0.0.0.0" }))}
              />
              {t("局域网开放 0.0.0.0")}
            </label>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="llama-port">{t("端口")}</label>
          <Input
            id="llama-port"
            type="number"
            min={1024}
            max={65535}
            value={draft.port}
            onChange={(event) => setDraft((current) => ({ ...current, port: Number(event.target.value) }))}
          />
        </div>

        <div className="space-y-1">
          <span className="text-sm font-medium">{t("默认模型")}</span>
          <Input value={defaultModelName || t("未设置")} readOnly className="text-muted-foreground" />
        </div>

        <div className="space-y-1 sm:col-span-2">
          <label className="text-sm font-medium" htmlFor="llama-mmproj">mmproj</label>
          <div className="flex gap-2">
            <Input
              id="llama-mmproj"
              value={draft.mmproj_path}
              placeholder={t("可选：多模态投影文件路径")}
              onChange={(event) => setDraft((current) => ({ ...current, mmproj_path: event.target.value }))}
            />
            <Button type="button" variant="outline" onClick={() => void browseMmproj()}>
              {t("浏览")}
            </Button>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="llama-ctx">{t("上下文长度")}</label>
          <Input
            id="llama-ctx"
            type="number"
            min={512}
            step={512}
            value={draft.infer.context_tokens}
            onChange={(event) => patchInfer("context_tokens", Number(event.target.value))}
          />
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="llama-kv">KV 缓存</label>
          <Select
            id="llama-kv"
            value={draft.infer.kv_level}
            onChange={(value) => patchInfer("kv_level", value)}
            options={[
              { value: "f16", label: "f16" },
              { value: "q8_0", label: "q8_0" },
              { value: "q4_0", label: "q4_0" },
            ]}
          />
        </div>

        <label className="flex items-center gap-2 text-sm">
          <Switch
            size="sm"
            checked={draft.infer.flash_attention}
            onCheckedChange={(checked) => patchInfer("flash_attention", checked)}
            aria-label={t("Flash Attention")}
          />
          {t("Flash Attention")}
        </label>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="llama-ngl">{t("GPU 层数 (ngl)")}</label>
          <Input
            id="llama-ngl"
            type="number"
            min={0}
            max={99}
            value={draft.infer.ngl}
            onChange={(event) => patchInfer("ngl", Number(event.target.value))}
          />
          <p className="text-xs text-muted-foreground">{t("99 = 全部 offload")}</p>
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="llama-threads">{t("线程数")}</label>
          <Input
            id="llama-threads"
            type="number"
            min={0}
            value={draft.infer.threads}
            onChange={(event) => patchInfer("threads", Number(event.target.value))}
          />
          <p className="text-xs text-muted-foreground">{t("0 = 自动")}</p>
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="llama-mtp">MTP</label>
          <Input
            id="llama-mtp"
            type="number"
            min={0}
            max={8}
            value={draft.infer.mtp_steps}
            onChange={(event) => patchInfer("mtp_steps", Number(event.target.value))}
          />
          <p className="text-xs text-muted-foreground">{t("0 = 关闭；需引擎与模型支持")}</p>
        </div>

        <div className="space-y-1 sm:col-span-2">
          <label className="text-sm font-medium" htmlFor="llama-key">API Key</label>
          <div className="flex gap-2">
            <Input
              id="llama-key"
              value={draft.infer.api_key}
              placeholder={t("留空 = 不鉴权")}
              onChange={(event) => patchInfer("api_key", event.target.value)}
            />
            <Button type="button" variant="outline" onClick={generateKey}>
              {t("生成")}
            </Button>
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <Switch
            size="sm"
            checked={draft.run.auto_trim_ram}
            onCheckedChange={(checked) =>
              setDraft((current) => ({
                ...current,
                run: { ...current.run, auto_trim_ram: checked },
              }))
            }
            aria-label={t("运行就绪后定时释放文件缓存")}
          />
          {t("运行就绪后定时释放文件缓存")}
        </label>

        <div className="space-y-1 sm:col-span-2">
          <label className="text-sm font-medium" htmlFor="llama-extra">{t("附加参数")}</label>
          <Input
            id="llama-extra"
            value={draft.infer.extra_args}
            placeholder={t("原样追加的 llama-server 参数")}
            onChange={(event) => patchInfer("extra_args", event.target.value)}
          />
        </div>
      </div>

      <div className="mt-4 flex justify-end">
        <Button type="button" onClick={() => void save()} disabled={saving}>
          {t("保存设置")}
        </Button>
      </div>
    </section>
  );
}
