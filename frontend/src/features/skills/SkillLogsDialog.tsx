import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { apiGet } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { StatusBadge } from "@/features/inventory/shared";
import type { SkillMigrationLog } from "./types";

export function SkillLogsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const [items, setItems] = useState<SkillMigrationLog[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    apiGet<SkillMigrationLog[]>("/skills/migrations")
      .then(setItems)
      .catch((error) => toast(errorMessage(error, fmt)))
      .finally(() => setLoading(false));
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[820px]">
        <DialogHeader>
          <DialogTitle>{t("迁移日志")}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[56vh] overflow-auto rounded-md border border-border">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="w-[18%] px-3 py-2 font-medium">{t("时间")}</th>
                <th className="w-[20%] px-3 py-2 font-medium">Skill</th>
                <th className="w-[22%] px-3 py-2 font-medium">{t("源")}</th>
                <th className="w-[22%] px-3 py-2 font-medium">{t("目标")}</th>
                <th className="w-[18%] px-3 py-2 font-medium">{t("结果")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-b border-border last:border-0">
                  <td className="truncate px-3 py-2 text-muted-foreground" title={item.migrate_time}>
                    {item.migrate_time}
                  </td>
                  <td className="truncate px-3 py-2" title={item.skill_name}>{item.skill_name}</td>
                  <td className="truncate px-3 py-2" title={item.source}>{item.source}</td>
                  <td className="truncate px-3 py-2" title={item.target}>{item.target}</td>
                  <td className="px-3 py-2" title={item.detail}>
                    <StatusBadge status={item.status} detail={item.detail} />
                  </td>
                </tr>
              ))}
              {!items.length && (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                    {loading ? t("加载中…") : t("暂无迁移记录")}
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
      </DialogContent>
    </Dialog>
  );
}
