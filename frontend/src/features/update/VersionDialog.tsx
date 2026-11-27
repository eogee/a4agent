import { useEffect, useState } from "react";
import { MarkdownBody } from "@/components/MarkdownBody";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { useUpdater } from "./UpdateProvider";

export function VersionDialog({
  open,
  onOpenChange,
  version,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  version: string;
}) {
  const { t } = useI18n();
  const { checkUpdate } = useUpdater();
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    fetch("changelog.md")
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
      })
      .then((text) => {
        if (!cancelled) setNotes(text);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[700px]">
        <DialogHeader>
          <DialogTitle>{t("版本与更新")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-semibold">
            {t("当前版本")} v{version || "—"}
          </span>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              onOpenChange(false);
              void checkUpdate(false);
            }}
          >
            {t("检查更新")}
          </Button>
          <a
            href="https://github.com/eogee/a4agent/releases"
            target="_blank"
            rel="noopener"
            className="text-xs text-success-strong hover:underline"
          >
            {t("完整发布说明（GitHub Releases）")}
          </a>
        </div>
        <OverlayScrollbar className="h-[420px] rounded-md border border-border bg-card" scrollClassName="p-4">
          {loading ? (
            <p className="text-sm text-muted-foreground">{t("加载中…")}</p>
          ) : failed ? (
            <p className="text-sm text-muted-foreground">
              {t("暂无更新说明，可点击上方链接查看 GitHub Releases。")}
            </p>
          ) : (
            <MarkdownBody text={notes} />
          )}
        </OverlayScrollbar>
      </DialogContent>
    </Dialog>
  );
}
