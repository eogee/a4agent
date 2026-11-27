import { useCallback, useEffect, useState } from "react";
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
import { cn } from "@/lib/utils";

interface ProxyStatus {
  running: boolean;
  port?: number;
  pid?: number;
}

export function ConfigsPage() {
  const { t, fmt } = useI18n();
  const [status, setStatus] = useState<ProxyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [stopping, setStopping] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/proxy/status");
      if (!response.ok) throw new Error(String(response.status));
      setStatus((await response.json()) as ProxyStatus);
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const stopProxy = async () => {
    setStopping(true);
    try {
      const response = await fetch("/api/v1/proxy/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) {
        let detail = "";
        try {
          const body = (await response.json()) as { detail?: unknown };
          if (typeof body.detail === "string") detail = body.detail;
        } catch {
          /* 非 JSON 错误体 */
        }
        throw new Error(detail || fmt("请求失败（HTTP {0}）", response.status));
      }
      setConfirmOpen(false);
      toast(t("代理服务已关闭"));
      await refresh();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error));
    } finally {
      setStopping(false);
    }
  };

  const running = status?.running === true;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-sm font-semibold">{t("代理服务")}</span>
          <span className="inline-flex items-center gap-1.5 text-sm" aria-live="polite">
            <span
              className={cn(
                "size-2 rounded-full",
                running ? "bg-success" : "bg-muted-foreground/40",
              )}
              aria-hidden
            />
            <span className={running ? "font-medium text-success-strong" : "text-muted-foreground"}>
              {loading
                ? t("加载中…")
                : running
                  ? fmt("运行中 · 端口 {0}", status?.port ?? "—")
                  : t("未运行")}
            </span>
          </span>
          <span className="flex-1" />
          {running && (
            <Button type="button" variant="outline" size="sm" onClick={() => setConfirmOpen(true)}>
              {t("关闭代理服务")}
            </Button>
          )}
        </div>
      </section>

      <div className="flex min-h-[280px] items-center justify-center rounded-lg border border-dashed border-border bg-card px-6 py-12 text-sm text-muted-foreground">
        {fmt("该页将在 {0} 中迁移", "WF1")}
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent showCloseButton={false} className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle>{t("关闭代理服务")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("关闭后当前 OpenAI 服务商将无法使用，需要重新切换配置才能恢复。确定关闭代理服务吗？")}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              {t("取消")}
            </Button>
            <Button type="button" variant="destructive" disabled={stopping} onClick={() => void stopProxy()}>
              {t("关闭代理服务")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
