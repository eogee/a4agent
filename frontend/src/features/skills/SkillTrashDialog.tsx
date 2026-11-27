import { useEffect, useState } from "react";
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
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { TOOL_LABELS, scopeLabel } from "@/features/inventory/shared";
import type { SkillTrashItem } from "./types";

interface TrashResponse {
  items: SkillTrashItem[];
  purged_expired: number;
}

export function SkillTrashDialog({
  open,
  onOpenChange,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const { t, fmt } = useI18n();
  const [items, setItems] = useState<SkillTrashItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<SkillTrashItem | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async (notifyPurged = false) => {
    setLoading(true);
    try {
      const data = await apiGet<TrashResponse>("/skills/trash");
      setItems(data.items);
      if (notifyPurged && data.purged_expired > 0) {
        toast(fmt("已清理 {0} 条过期条目", data.purged_expired));
      }
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
  }, [open]);

  const restore = async (item: SkillTrashItem) => {
    try {
      await apiSend(`/skills/trash/${item.id}/restore`, "POST", {});
      toast(t("已恢复"));
      await load();
      onChanged();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const purge = async () => {
    if (!purgeTarget) return;
    setBusy(true);
    try {
      await apiSend(`/skills/trash/${purgeTarget.id}`, "DELETE", {});
      toast(t("已彻底删除"));
      setPurgeTarget(null);
      await load();
      onChanged();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle>{t("技能回收站")}</DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <p className="flex-1 text-xs text-muted-foreground">{t("30 天内可恢复；过期条目在打开或刷新时清理。")}</p>
          <Button type="button" size="xs" variant="outline" disabled={loading} onClick={() => void load(true)}>
            {t("刷新状态")}
          </Button>
        </div>
        <div className="max-h-[52vh] overflow-auto rounded-md border border-border">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="w-[24%] px-3 py-2 font-medium">{t("名称")}</th>
                <th className="w-[44%] px-3 py-2 font-medium">{t("原位置")}</th>
                <th className="w-[14%] px-3 py-2 font-medium">{t("剩余天数")}</th>
                <th className="w-[18%] px-3 py-2 text-right font-medium">{t("操作")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-border last:border-0">
                  <td className="truncate px-3 py-2" title={item.name}>{item.name}</td>
                  <td className="truncate px-3 py-2 text-muted-foreground" title={item.original_path}>
                    {scopeLabel(item.scope, item.project, t)} · {TOOL_LABELS[item.tool] ?? item.tool}
                  </td>
                  <td className="px-3 py-2">{fmt("{0} 天", item.days_left)}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      <Button type="button" size="xs" variant="outline" onClick={() => void restore(item)}>
                        {t("恢复")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setPurgeTarget(item)}
                      >
                        {t("彻底删除")}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
              {!items.length && (
                <tr>
                  <td colSpan={4} className="px-3 py-8 text-center text-muted-foreground">
                    {loading ? t("加载中…") : t("回收站为空")}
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

        <ConfirmDialog
          open={purgeTarget !== null}
          onOpenChange={(next) => { if (!next) setPurgeTarget(null); }}
          title={t("彻底删除")}
          description={purgeTarget ? fmt("确定彻底删除「{0}」？此操作不可恢复。", purgeTarget.name) : ""}
          destructive
          busy={busy}
          confirmText={t("彻底删除")}
          onConfirm={() => void purge()}
        />
      </DialogContent>
    </Dialog>
  );
}
