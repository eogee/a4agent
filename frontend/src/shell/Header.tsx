import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export function Header() {
  const { lang, setLang, t, fmt } = useI18n();

  const quit = async () => {
    const api = window.pywebview?.api;
    if (!api?.quit_app) {
      toast(t("浏览器形态请直接关闭页面"));
      return;
    }
    let running = 0;
    try {
      running = (await api.running_tasks?.())?.running ?? 0;
    } catch {
      /* 计数失败按无在跑任务处理（与旧实现一致） */
    }
    const message =
      running > 0
        ? fmt("仍有 {0} 个任务在跑，退出会终止它们。确定退出 a4agent？", running)
        : t("确定退出 a4agent？");
    if (!window.confirm(message)) return;
    await api.quit_app();
  };

  return (
    <header className="flex h-14 shrink-0 items-center gap-4 border-b border-border bg-card px-5 shadow-sm">
      <div className="flex min-w-0 items-center gap-2">
        <img src="/logo.png" alt="" className="size-[22px] shrink-0" />
        <span className="truncate text-[20px] font-semibold tracking-tight">a4agent</span>
      </div>

      <div className="flex-1" />

      <div className="flex items-center gap-3">
        <div
          role="group"
          aria-label={t("切换语言")}
          data-i18n-skip
          className="flex items-center rounded-md border border-border p-0.5"
        >
          <button
            type="button"
            aria-pressed={lang === "zh"}
            className={cn(
              "h-6 rounded px-2 text-xs transition-colors",
              lang === "zh"
                ? "bg-accent font-medium text-accent-foreground"
                : "text-muted-foreground hover:bg-muted",
            )}
            onClick={() => setLang("zh")}
          >
            中
          </button>
          <button
            type="button"
            aria-pressed={lang === "en"}
            className={cn(
              "h-6 rounded px-2 text-xs transition-colors",
              lang === "en"
                ? "bg-accent font-medium text-accent-foreground"
                : "text-muted-foreground hover:bg-muted",
            )}
            onClick={() => setLang("en")}
          >
            EN
          </button>
        </div>

        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>{t("代理服务")}</span>
          <Switch
            checked={false}
            disabled
            aria-label={t("代理服务")}
            title={t("暂不可用")}
          />
        </div>

        <button
          type="button"
          className="text-sm text-success-strong transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onClick={() => toast(fmt("该页将在 {0} 中迁移", "WF1"))}
        >
          {t("检查更新")}
        </button>

        <button
          type="button"
          className="text-sm text-success-strong transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          title={t("退出 a4agent（关窗只是转入后台）")}
          onClick={() => void quit()}
        >
          {t("退出")}
        </button>
      </div>
    </header>
  );
}
