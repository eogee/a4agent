import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { errorMessage } from "@/lib/errors";
import { useDirPicker } from "@/lib/dir-picker";
import { cn } from "@/lib/utils";
import { strataApi } from "./api";
import type { StrataPrepareProgress } from "./types";

const POLL_MS = 2000;

function Field({
  label,
  value,
  onChange,
  placeholder,
  action,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  action: React.ReactNode;
}) {
  return (
    <label className="space-y-1">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex gap-2">
        <Input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
        {action}
      </div>
    </label>
  );
}

export function StrataPrepareCard({ onAdopted }: { onAdopted?: () => void }) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const [source, setSource] = useState("");
  const [outDir, setOutDir] = useState("");
  const [mtp, setMtp] = useState("");
  const [mmproj, setMmproj] = useState("");
  const [modelName, setModelName] = useState("qwen4-35b-a3b-q4km");
  const [progress, setProgress] = useState<StrataPrepareProgress | null>(null);
  const [starting, setStarting] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const pollTimer = useRef<number | null>(null);

  const running = progress?.running === true;

  const tick = useCallback(async () => {
    try {
      setProgress(await strataApi.prepareProgress());
    } catch {
      /* 轮询失败静默 */
    }
  }, []);

  useEffect(() => {
    void tick();
  }, [tick]);

  useEffect(() => {
    if (!running) {
      if (pollTimer.current !== null) window.clearInterval(pollTimer.current);
      pollTimer.current = null;
      return;
    }
    pollTimer.current = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      if (pollTimer.current !== null) window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    };
  }, [running, tick]);

  const browseFile = async (setter: (value: string) => void) => {
    const pickFile = window.pywebview?.api?.select_file;
    if (typeof pickFile !== "function") {
      toast(t("浏览器模式下请手动粘贴文件路径"));
      return;
    }
    try {
      const picked = await pickFile();
      if (picked) setter(picked);
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const browseDir = async () => {
    try {
      const picked = await pick({ title: t("选择目录") });
      if (picked) setOutDir(picked);
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const start = async () => {
    if (!source.trim() || !outDir.trim()) {
      toast(t("开始前请填写源 GGUF 与输出目录"));
      return;
    }
    setStarting(true);
    try {
      await strataApi.prepareStart({
        source_gguf: source.trim(),
        out_dir: outDir.trim(),
        mtp_gguf: mtp.trim() || undefined,
        mmproj: mmproj.trim() || undefined,
        model_name: modelName.trim() || undefined,
      });
      toast(t("已开始预处理"));
      await tick();
    } catch (err) {
      toast(errorMessage(err, fmt));
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    try {
      setProgress(await strataApi.prepareCancel());
      toast(t("已取消预处理"));
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const adopt = async () => {
    if (!progress?.run_config_path) return;
    setAdopting(true);
    try {
      await strataApi.adopt(progress.run_config_path);
      toast(t("已接管运行配置"));
      onAdopted?.();
    } catch (err) {
      toast(errorMessage(err, fmt));
    } finally {
      setAdopting(false);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <h2 className="text-sm font-semibold">{t("模型预处理")}</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("把 GGUF 转成引擎私有制品并生成运行配置（仅使用本地文件，不下载模型）。")}
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field
          label={t("源 GGUF")}
          value={source}
          onChange={setSource}
          placeholder="C:/models/Qwen4-35B-A3B-run/Qwen4-35B-A3B-Q4_K_M.gguf"
          action={
            <Button type="button" variant="outline" onClick={() => void browseFile(setSource)}>
              {t("浏览")}
            </Button>
          }
        />
        <Field
          label={t("输出目录")}
          value={outDir}
          onChange={setOutDir}
          placeholder="C:/models/Qwen4-35B-A3B-run"
          action={
            <Button type="button" variant="outline" onClick={() => void browseDir()}>
              {t("选择目录")}
            </Button>
          }
        />
        <Field
          label={t("MTP GGUF（可选）")}
          value={mtp}
          onChange={setMtp}
          placeholder="C:/models/…/mtp-Qwen4-35B-A3B-Q8_0.gguf"
          action={
            <Button type="button" variant="outline" onClick={() => void browseFile(setMtp)}>
              {t("浏览")}
            </Button>
          }
        />
        <Field
          label={t("视觉投影器 mmproj（可选）")}
          value={mmproj}
          onChange={setMmproj}
          placeholder="C:/models/…/mmproj-Qwen4-35B-A3B-Q8_0.gguf"
          action={
            <Button type="button" variant="outline" onClick={() => void browseFile(setMmproj)}>
              {t("浏览")}
            </Button>
          }
        />
        <Field
          label={t("模型名")}
          value={modelName}
          onChange={setModelName}
          action={<span />}
        />
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        {t("生成参数：上下文 409600、KV int8、spec 2（可在运行配置中修改）。")}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("预计输出约 25 GB，建议目标磁盘剩余 ≥ 70 GB；转换通常需 30–60 分钟，期间请勿退出应用。")}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => void start()} disabled={starting || running}>
          {running ? t("正在预处理…") : t("开始预处理")}
        </Button>
        {running && (
          <Button type="button" size="sm" variant="outline" onClick={() => void cancel()}>
            {t("取消")}
          </Button>
        )}
        {progress?.done && progress.run_config_path && (
          <Button type="button" size="sm" variant="outline" onClick={() => void adopt()} disabled={adopting}>
            {t("接管运行配置")}
          </Button>
        )}
      </div>

      {progress && progress.stages.length > 0 && (
        <div className="mt-3 space-y-1.5 rounded-md border border-border bg-muted/40 p-3">
          {progress.stages.map((stage, index) => {
            const current = progress.running && index === progress.stage_index;
            const passed = index < progress.stage_index || (progress.done && index <= progress.stage_index);
            return (
              <div key={stage} className="flex items-center gap-2 text-xs">
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    current && "bg-success",
                    !current && passed && "bg-muted-foreground",
                    !current && !passed && "bg-muted-foreground/30",
                  )}
                  aria-hidden
                />
                <span className={cn(current ? "font-medium text-foreground" : "text-muted-foreground")}>
                  {stage}
                </span>
                {current && <span className="text-success-strong">{t("进行中")}</span>}
              </div>
            );
          })}
          {progress.detail && (
            <p className="pt-1 font-mono text-[11px] text-muted-foreground" title={progress.detail}>
              {progress.detail}
            </p>
          )}
          {progress.done && progress.run_config_path && (
            <p className="text-xs text-muted-foreground">
              {fmt("运行配置：{0}", progress.run_config_path)}
            </p>
          )}
          {progress.error && <p className="text-xs text-destructive">{progress.error}</p>}
        </div>
      )}
    </section>
  );
}
