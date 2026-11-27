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
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";

interface Provider {
  id: number;
  name: string;
  api_base: string;
  api_type: "anthropic" | "openai";
  native_responses: boolean;
  is_custom: boolean;
  created_at: string;
}

interface ProvidersPageProps {
  startCreate?: boolean;
  onConsumeStart?: () => void;
  returnToConfig?: boolean;
  onCreatedReturn?: () => void;
}

export function ProvidersPage({
  startCreate = false,
  onConsumeStart,
  returnToConfig = false,
  onCreatedReturn,
}: ProvidersPageProps) {
  const { t, fmt } = useI18n();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [form, setForm] = useState({
    name: "",
    apiBase: "",
    apiType: "anthropic" as "anthropic" | "openai",
    nativeResponses: false,
    isCustom: true,
  });
  const [saving, setSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<Provider | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [createdReturn, setCreatedReturn] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setProviders(await apiGet<Provider[]>("/providers"));
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setLoading(false);
    }
  }, [fmt]);

  useEffect(() => {
    void load();
  }, []);

  const openForm = (provider: Provider | null) => {
    setEditing(provider);
    setForm({
      name: provider?.name ?? "",
      apiBase: provider?.api_base ?? "",
      apiType: provider?.api_type ?? "anthropic",
      nativeResponses: provider?.native_responses ?? false,
      isCustom: provider?.is_custom ?? true,
    });
    setFormOpen(true);
  };

  useEffect(() => {
    if (startCreate) {
      setCreatedReturn(returnToConfig);
      onConsumeStart?.();
      openForm(null);
    }
  }, [startCreate]);

  const save = async () => {
    const name = form.name.trim();
    const apiBase = form.apiBase.trim();
    if (!name || !apiBase) {
      toast(t("请填写名称和 Base URL"));
      return;
    }
    const body = {
      name,
      api_base: apiBase,
      api_type: form.apiType,
      native_responses: form.nativeResponses,
      is_custom: form.isCustom,
    };
    setSaving(true);
    try {
      if (editing) await apiSend(`/providers/${editing.id}`, "PUT", body);
      else await apiSend("/providers", "POST", body);
      toast(t("保存成功"));
      setFormOpen(false);
      await load();
      if (!editing && createdReturn) {
        setCreatedReturn(false);
        onCreatedReturn?.();
      }
    } catch (err) {
      toast(errorMessage(err, fmt));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiSend(`/providers/${deleteTarget.id}`, "DELETE", {});
      toast(t("已删除"));
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast(errorMessage(err, fmt));
    } finally {
      setDeleting(false);
    }
  };

  const protocolLabel = (provider: Provider) => {
    if (provider.api_type !== "openai") return "Anthropic";
    return provider.native_responses
      ? t("OpenAI 兼容（原生 Responses）")
      : t("OpenAI 兼容（本地代理）");
  };

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 shadow-sm">
        <h2 className="text-sm font-semibold">{t("供应商模板")}</h2>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setCreatedReturn(false);
            openForm(null);
          }}
        >
          {t("新增供应商")}
        </Button>
      </section>

      {loading ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("加载中…")}
        </div>
      ) : error ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-destructive">
          {error}
        </div>
      ) : providers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("还没有供应商，点击右上角「新增供应商」创建")}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card shadow-sm">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="w-[22%] px-3 py-2 font-medium">{t("名称")}</th>
                <th className="w-[34%] px-3 py-2 font-medium">Base URL</th>
                <th className="w-[22%] px-3 py-2 font-medium">{t("协议")}</th>
                <th className="w-[10%] px-3 py-2 font-medium">{t("来源")}</th>
                <th className="w-[12%] px-3 py-2 text-right font-medium">{t("操作")}</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.id} className="border-b border-border last:border-0">
                  <td className="truncate px-3 py-2" title={provider.name}>
                    {provider.name}
                  </td>
                  <td className="truncate px-3 py-2 text-muted-foreground" title={provider.api_base}>
                    {provider.api_base}
                  </td>
                  <td className="truncate px-3 py-2" title={protocolLabel(provider)}>
                    {protocolLabel(provider)}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {provider.is_custom ? t("自定义") : t("预置")}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setCreatedReturn(false);
                          openForm(provider);
                        }}
                      >
                        {t("编辑")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setDeleteTarget(provider)}
                      >
                        {t("删除")}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>{editing ? t("编辑供应商") : t("新增供应商")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="provider-name">{t("名称")}</label>
              <Input
                id="provider-name"
                value={form.name}
                placeholder={t("如：硅基流动")}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="provider-base">Base URL</label>
              <Input
                id="provider-base"
                value={form.apiBase}
                placeholder={t("如：https://api.siliconflow.cn/v1")}
                onChange={(event) => setForm((current) => ({ ...current, apiBase: event.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="provider-type">{t("协议类型")}</label>
              <select
                id="provider-type"
                value={form.apiType}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    apiType: event.target.value as "anthropic" | "openai",
                  }))
                }
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                <option value="anthropic">{t("Anthropic（Claude Code 原生）")}</option>
                <option value="openai">{t("OpenAI 兼容（走本地翻译代理）")}</option>
              </select>
              <p className="text-xs text-muted-foreground">
                {t("Codex 需使用 OpenAI 兼容（Responses）接口；上游原生支持 Responses 时可勾选下方开关直连，否则经本地代理。")}
              </p>
            </div>
            {form.apiType === "openai" && (
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <span className="text-sm font-medium">{t("原生 Responses")}</span>
                  <p className="text-xs text-muted-foreground">
                    {t("上游原生支持 OpenAI Responses（如 DeepSeek）时开启：Codex 将直连上游，无需本地代理。")}
                  </p>
                </div>
                <Switch
                  checked={form.nativeResponses}
                  onCheckedChange={(checked) =>
                    setForm((current) => ({ ...current, nativeResponses: checked }))
                  }
                  aria-label={t("原生 Responses")}
                />
              </div>
            )}
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm font-medium">{t("自定义")}</span>
              <Switch
                checked={form.isCustom}
                onCheckedChange={(checked) => setForm((current) => ({ ...current, isCustom: checked }))}
                aria-label={t("自定义")}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setFormOpen(false)} disabled={saving}>
              {t("取消")}
            </Button>
            <Button type="button" onClick={() => void save()} disabled={saving}>
              {t("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title={t("删除确认")}
        description={
          <>
            <p>{deleteTarget ? fmt("确定删除供应商「{0}」？", deleteTarget.name) : ""}</p>
            <p className="mt-1 text-xs">{t("该供应商下有配置方案时无法删除")}</p>
          </>
        }
        destructive
        busy={deleting}
        onConfirm={() => void remove()}
        confirmText={t("删除")}
      />
    </div>
  );
}
