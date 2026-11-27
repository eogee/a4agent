import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { NavIntent } from "@/config/nav";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { ProviderPicker, type ProviderOption } from "./ProviderPicker";

interface Provider extends ProviderOption {
  api_base: string;
  is_custom: boolean;
  created_at: string;
}

interface ConfigItem {
  id: number;
  name: string;
  provider_id: number;
  model: string;
  targets: string;
  is_active: boolean;
  provider?: Provider | null;
}

interface StatusDto {
  version?: string;
  active_config?: ConfigItem | null;
  current_model?: string | null;
  current_codex_model?: string | null;
}

interface ProxyStatus {
  running: boolean;
  port?: number;
  pid?: number;
}

interface ConfigsPageProps {
  intent?: NavIntent;
  onConsumeIntent?: () => void;
  onNavigate?: (id: string, intent?: NavIntent) => void;
}

const HANDED_OVER: Record<string, string> = { dsh: "DSH", zcode: "ZCode", pi: "Pi" };

function splitTargets(targets: string): string[] {
  return (targets || "claude")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function ConfigsPage({ intent, onConsumeIntent, onNavigate }: ConfigsPageProps) {
  const { t, fmt } = useI18n();
  const [status, setStatus] = useState<StatusDto | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [configs, setConfigs] = useState<ConfigItem[]>([]);
  const [configsError, setConfigsError] = useState("");
  const [loading, setLoading] = useState(true);

  const [proxy, setProxy] = useState<ProxyStatus | null>(null);
  const [proxyLoading, setProxyLoading] = useState(true);
  const [proxyConfirm, setProxyConfirm] = useState(false);
  const [proxyStopping, setProxyStopping] = useState(false);

  const [providers, setProviders] = useState<Provider[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ConfigItem | null>(null);
  const [form, setForm] = useState({
    name: "",
    providerId: null as number | null,
    apiKey: "",
    model: "",
    targets: ["claude"] as string[],
  });
  const [saving, setSaving] = useState(false);

  const [switchTarget, setSwitchTarget] = useState<ConfigItem | null>(null);
  const [restart, setRestart] = useState(false);
  const [switching, setSwitching] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<ConfigItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadStatus = useCallback(async () => {
    setStatusError(false);
    try {
      setStatus(await apiGet<StatusDto>("/status"));
    } catch {
      setStatusError(true);
    }
  }, []);

  const loadConfigs = useCallback(async () => {
    setConfigsError("");
    try {
      setConfigs(await apiGet<ConfigItem[]>("/configs"));
    } catch (error) {
      setConfigsError(errorMessage(error, fmt));
    } finally {
      setLoading(false);
    }
  }, [fmt]);

  const loadProxy = useCallback(async () => {
    try {
      setProxy(await apiGet<ProxyStatus>("/proxy/status"));
    } catch {
      setProxy(null);
    } finally {
      setProxyLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadConfigs();
    void loadProxy();
  }, []);

  const openForm = async (config: ConfigItem | null) => {
    setEditing(config);
    setForm({
      name: config?.name ?? "",
      providerId: config?.provider_id ?? null,
      apiKey: "",
      model: config?.model ?? "",
      targets: config ? splitTargets(config.targets) : ["claude"],
    });
    setFormOpen(true);
    try {
      setProviders(await apiGet<Provider[]>("/providers"));
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  useEffect(() => {
    if (intent?.type === "configs-new") {
      onConsumeIntent?.();
      void openForm(null);
    }
  }, [intent]);

  const toggleTarget = (target: string) => {
    setForm((current) => ({
      ...current,
      targets: current.targets.includes(target)
        ? current.targets.filter((item) => item !== target)
        : [...current.targets, target],
    }));
  };

  const saveConfig = async () => {
    const name = form.name.trim();
    const model = form.model.trim();
    if (!name || !form.providerId || !model) {
      toast(t("请填写方案名称、服务商和模型"));
      return;
    }
    if (!editing && !form.apiKey.trim()) {
      toast(t("请填写 API Key"));
      return;
    }
    if (!form.targets.length) {
      toast(t("请至少选择一个应用目标（Claude Code / Codex）"));
      return;
    }
    const provider = providers.find((item) => item.id === form.providerId);
    if (form.targets.includes("codex") && provider && provider.api_type !== "openai") {
      toast(t("Codex 需使用 OpenAI 兼容接口，请更换服务商或去掉 Codex 目标"));
      return;
    }
    const body: Record<string, unknown> = {
      name,
      provider_id: form.providerId,
      model,
      targets: form.targets.join(","),
    };
    if (form.apiKey.trim()) body.api_key = form.apiKey.trim();
    setSaving(true);
    try {
      if (editing) await apiSend(`/configs/${editing.id}`, "PUT", body);
      else await apiSend("/configs", "POST", body);
      toast(t("保存成功"));
      setFormOpen(false);
      await loadConfigs();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setSaving(false);
    }
  };

  const confirmSwitch = async () => {
    if (!switchTarget) return;
    setSwitching(true);
    try {
      const result = await apiSend<{
        message?: string;
        process_info?: { detail?: string } | null;
      }>(`/switch/${switchTarget.id}`, "POST", { restart });
      const info = result.process_info?.detail || "";
      toast((result.message || t("切换成功")) + (info ? `，${info}` : ""), { duration: 3200 });
      setSwitchTarget(null);
      await Promise.all([loadConfigs(), loadStatus(), loadProxy()]);
    } catch (error) {
      toast(errorMessage(error, fmt), { duration: 3000 });
    } finally {
      setSwitching(false);
    }
  };

  const deleteConfig = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiSend(`/configs/${deleteTarget.id}`, "DELETE", {});
      toast(t("已删除"));
      setDeleteTarget(null);
      await Promise.all([loadConfigs(), loadStatus()]);
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setDeleting(false);
    }
  };

  const stopProxy = async () => {
    setProxyStopping(true);
    try {
      await apiSend("/proxy/stop", "POST", {});
      setProxyConfirm(false);
      toast(t("代理服务已关闭"));
      await loadProxy();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setProxyStopping(false);
    }
  };

  const renderStatus = () => {
    if (statusError) return t("状态获取失败");
    if (!status) return t("加载中…");
    const active = status.active_config;
    if (!active) return t("未设置（使用默认配置）");
    const providerName = active.provider?.name ?? `#${active.provider_id}`;
    const codex = splitTargets(active.targets).includes("codex");
    return (
      <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
        <span className="font-semibold text-foreground">{active.name}</span>
        <span className="text-muted-foreground">
          （{providerName} · {active.model}）
        </span>
        {status.current_model && status.current_model !== active.model && (
          <span className="text-warning">⚠ {fmt("配置文件内为 {0}", status.current_model)}</span>
        )}
        {codex && (
          <span className="text-muted-foreground">
            ·{" "}
            {status.current_codex_model
              ? fmt("Codex: {0}", status.current_codex_model)
              : t("Codex 待配置")}
          </span>
        )}
      </span>
    );
  };

  const targetBadges = (targets: string) =>
    splitTargets(targets).map((target) => {
      if (target === "claude") {
        return (
          <span key={target} className="rounded bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-warning">
            Claude
          </span>
        );
      }
      if (target === "codex") {
        return (
          <span key={target} className="rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-foreground">
            Codex
          </span>
        );
      }
      const label = HANDED_OVER[target];
      if (!label) return null;
      return (
        <span
          key={target}
          title={t("该端已改为在应用内自配，本工具不再代管")}
          className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
        >
          {label} · {t("已移交")}
        </span>
      );
    });

  const running = proxy?.running === true;
  const switchTargets = switchTarget ? splitTargets(switchTarget.targets) : [];
  const handedOver = switchTargets.filter((target) => HANDED_OVER[target]).map((target) => HANDED_OVER[target]);

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card px-4 py-3 shadow-sm">
        <span className="shrink-0 text-sm text-muted-foreground">{t("当前生效：")}</span>
        <div className="min-w-0 flex-1 text-sm">{renderStatus()}</div>
        <Button type="button" size="sm" onClick={() => void openForm(null)}>
          {t("新增配置")}
        </Button>
      </section>

      <section className="rounded-lg border border-border bg-card px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-sm font-semibold">{t("代理服务")}</span>
          <span className="inline-flex items-center gap-1.5 text-sm" aria-live="polite">
            <span
              className={cn("size-2 rounded-full", running ? "bg-success" : "bg-muted-foreground/40")}
              aria-hidden
            />
            <span className={running ? "font-medium text-success-strong" : "text-muted-foreground"}>
              {proxyLoading
                ? t("加载中…")
                : running
                  ? fmt("运行中 · 端口 {0}", proxy?.port ?? "—")
                  : t("未运行")}
            </span>
          </span>
          <span className="flex-1" />
          {running && (
            <Button type="button" variant="outline" size="sm" onClick={() => setProxyConfirm(true)}>
              {t("关闭代理服务")}
            </Button>
          )}
        </div>
      </section>

      {loading ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("加载中…")}
        </div>
      ) : configsError ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-destructive">
          {configsError}
        </div>
      ) : configs.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("还没有配置方案，点击页头「新增配置」创建")}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
          {configs.map((config) => (
            <article
              key={config.id}
              className={cn(
                "relative rounded-lg border bg-card p-4 shadow-sm",
                config.is_active ? "border-success ring-1 ring-success/30" : "border-border",
              )}
            >
              {config.is_active && (
                <span className="absolute top-3 right-3 rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-foreground">
                  {t("使用中")}
                </span>
              )}
              <h3 className="truncate pr-14 text-base font-semibold" title={config.name}>
                {config.name}
              </h3>
              <p className="mt-1 truncate text-sm text-muted-foreground" title={`${config.provider?.name ?? ""} · ${config.model}`}>
                {config.provider?.name ?? `#${config.provider_id}`} · {config.model}
              </p>
              <div className="mt-2 flex flex-wrap gap-1">{targetBadges(config.targets)}</div>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={() => { setRestart(false); setSwitchTarget(config); }}>
                  {t("切换")}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => void openForm(config)}>
                  {t("编辑")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="text-destructive hover:text-destructive"
                  onClick={() => setDeleteTarget(config)}
                >
                  {t("删除")}
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>{editing ? t("编辑配置方案") : t("新增配置方案")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="config-name">{t("方案名称")}</label>
              <Input
                id="config-name"
                value={form.name}
                placeholder={t("如：日常开发 / 写作")}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <span className="text-sm font-medium">{t("服务商")}</span>
              <ProviderPicker
                providers={providers}
                value={form.providerId}
                onChange={(id) => setForm((current) => ({ ...current, providerId: id }))}
              />
              <button
                type="button"
                className="text-xs text-success-strong hover:underline"
                onClick={() => {
                  setFormOpen(false);
                  onNavigate?.("providers", { type: "providers-create-return" });
                }}
              >
                {t("没有你的供应商？点此添加")}
              </button>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="config-key">{t("API Key")}</label>
              <Input
                id="config-key"
                type="password"
                value={form.apiKey}
                placeholder={editing ? t("留空则不修改") : t("粘贴 API Key")}
                onChange={(event) => setForm((current) => ({ ...current, apiKey: event.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="config-model">{t("模型")}</label>
              <Input
                id="config-model"
                value={form.model}
                placeholder={t("如：glm-4.7-flash")}
                onChange={(event) => setForm((current) => ({ ...current, model: event.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <span className="text-sm font-medium">{t("应用目标")}</span>
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-success"
                    checked={form.targets.includes("claude")}
                    onChange={() => toggleTarget("claude")}
                  />
                  Claude Code
                </label>
                <label className="inline-flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-success"
                    checked={form.targets.includes("codex")}
                    onChange={() => toggleTarget("codex")}
                  />
                  Codex
                </label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("DSH / ZCode / Pi 已在各自应用内支持自定义供应商，请直接在那里配置")}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              {t("取消")}
            </Button>
            <Button type="button" onClick={() => void saveConfig()} disabled={saving}>
              {t("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={switchTarget !== null} onOpenChange={(open) => { if (!open) setSwitchTarget(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t("确认切换")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p>{switchTarget ? fmt("确定切换到「{0}」？", switchTarget.name) : ""}</p>
            {switchTargets.includes("claude") && (
              <label className="flex items-center gap-2 text-muted-foreground">
                <input
                  type="checkbox"
                  className="size-4 accent-success"
                  checked={restart}
                  onChange={(event) => setRestart(event.target.checked)}
                />
                {t("切换后重启 Claude Code（若正在运行）")}
              </label>
            )}
            {switchTargets.includes("codex") && (
              <p className="text-xs text-muted-foreground">
                {t("Codex 配置写入后需重启 Codex 才生效")}
              </p>
            )}
            {handedOver.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {fmt("{0} 的配置不再由本工具写入，请在该应用内自行配置", handedOver.join(" / "))}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSwitchTarget(null)} disabled={switching}>
              {t("取消")}
            </Button>
            <Button type="button" onClick={() => void confirmSwitch()} disabled={switching}>
              {t("确认切换")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title={t("删除确认")}
        description={deleteTarget ? fmt("确定删除「{0}」？", deleteTarget.name) : ""}
        destructive
        busy={deleting}
        onConfirm={() => void deleteConfig()}
        confirmText={t("删除")}
      />

      <ConfirmDialog
        open={proxyConfirm}
        onOpenChange={setProxyConfirm}
        title={t("关闭代理服务")}
        description={t("关闭后当前 OpenAI 服务商将无法使用，需要重新切换配置才能恢复。确定关闭代理服务吗？")}
        destructive
        busy={proxyStopping}
        onConfirm={() => void stopProxy()}
        confirmText={t("关闭代理服务")}
      />
    </div>
  );
}
