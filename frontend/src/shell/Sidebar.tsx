import { useState } from "react";
import { Languages, LogOut, PanelLeftClose, PanelLeftOpen, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { NAV_GROUPS, type NavItem } from "@/config/nav";
import { useUpdater } from "@/features/update/UpdateProvider";
import { useI18n } from "@/i18n";
import { openExternal } from "@/lib/external";
import { cn } from "@/lib/utils";

function LangSeg() {
  const { lang, setLang } = useI18n();
  return (
    <div
      data-i18n-skip
      className="flex items-center rounded-md border border-border p-0.5"
    >
      <button
        type="button"
        aria-pressed={lang === "zh"}
        className={cn(
          "h-5 rounded px-1.5 text-[11px] transition-colors",
          lang === "zh"
            ? "bg-accent font-medium text-accent-foreground"
            : "text-muted-foreground hover:bg-muted",
        )}
        onClick={() => {
          setLang("zh");
          toast.dismiss();
        }}
      >
        中
      </button>
      <button
        type="button"
        aria-pressed={lang === "en"}
        className={cn(
          "h-5 rounded px-1.5 text-[11px] transition-colors",
          lang === "en"
            ? "bg-accent font-medium text-accent-foreground"
            : "text-muted-foreground hover:bg-muted",
        )}
        onClick={() => {
          setLang("en");
          toast.dismiss();
        }}
      >
        EN
      </button>
    </div>
  );
}

export function Sidebar({
  active,
  collapsed,
  onNavigate,
  onToggleCollapsed,
  variant = "desktop",
  onClose,
}: {
  active: string;
  collapsed: boolean;
  onNavigate: (id: string) => void;
  onToggleCollapsed: () => void;
  variant?: "desktop" | "drawer";
  onClose?: () => void;
}) {
  const { lang, setLang, t, fmt } = useI18n();
  const { checkUpdate } = useUpdater();
  const [quitPrompt, setQuitPrompt] = useState<string | null>(null);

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
      /* 计数失败按无在跑任务处理 */
    }
    setQuitPrompt(
      running > 0
        ? fmt("仍有 {0} 个任务在跑，退出会终止它们。确定退出 a4agent？", running)
        : t("确定退出 a4agent？"),
    );
  };

  const doQuit = async () => {
    setQuitPrompt(null);
    await window.pywebview?.api?.quit_app?.();
  };

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const selected = item.id === active;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => onNavigate(item.id)}
        title={collapsed ? t(item.label) : undefined}
        aria-current={selected ? "page" : undefined}
        className={cn(
          "relative my-px flex h-9 w-full items-center gap-2.5 rounded-md px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          collapsed && "justify-center px-0",
          selected
            ? "bg-accent font-medium text-accent-foreground"
            : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <Icon
          className={cn("size-4 shrink-0", selected && "text-success-strong")}
          aria-hidden
        />
        <span className={cn("truncate", collapsed && "sr-only")}>{t(item.label)}</span>
      </button>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div
        className={cn(
          "flex h-14 shrink-0 items-center px-3",
          collapsed ? "justify-center px-0" : "justify-between",
        )}
      >
        {collapsed && variant === "desktop" ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={t("展开侧栏")}
            title={t("展开侧栏")}
            onClick={onToggleCollapsed}
          >
            <PanelLeftOpen aria-hidden />
          </Button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onNavigate("configs")}
              className="flex min-w-0 items-center gap-2 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              title={collapsed ? "a4agent" : undefined}
            >
              <img src="/logo.png" alt="" className="size-[22px] shrink-0" />
              <span className={cn("truncate text-[18px] font-semibold tracking-tight", collapsed && "sr-only")}>
                a4agent
              </span>
            </button>

            {variant === "drawer" ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label={t("关闭导航")}
                onClick={onClose}
              >
                <X aria-hidden />
              </Button>
            ) : (
              !collapsed && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label={t("收起侧栏")}
                  onClick={onToggleCollapsed}
                >
                  <PanelLeftClose aria-hidden />
                </Button>
              )
            )}
          </>
        )}
      </div>

      <OverlayScrollbar className="flex-1" scrollClassName="px-2 py-1">
        <nav className="flex flex-col" aria-label={t("主导航")}>
          {NAV_GROUPS.map((group, groupIndex) => (
            <div key={group.id}>
              {!collapsed && (
                <p className="px-3 pt-3 pb-1 text-xs text-muted-foreground">{t(group.label)}</p>
              )}
              {collapsed && groupIndex > 0 && <Separator className="my-2" />}
              {group.items.map(renderItem)}
            </div>
          ))}
        </nav>
        {!collapsed && variant === "desktop" && (
          <a
            href="https://eogee.com/activity/8"
            target="_blank"
            rel="noopener"
            onClick={(event) => {
              event.preventDefault();
              openExternal("https://eogee.com/activity/8");
            }}
            className="mt-3 block overflow-hidden rounded-md border border-border mx-3 transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            title={t("EOGEE · Qoder 大使邀请礼")}
          >
            <img
              src="/qoder-ambassador-sidebar.png"
              alt={t("EOGEE · Qoder 大使邀请礼")}
              className="block w-full"
              loading="lazy"
            />
          </a>
        )}
      </OverlayScrollbar>

      <div className="shrink-0 border-t border-border p-2">
        {collapsed ? (
          <div className="flex flex-col items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title={t("语言")}
              aria-label={t("语言")}
              onClick={() => {
                setLang(lang === "zh" ? "en" : "zh");
                toast.dismiss();
              }}
            >
              <Languages aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title={t("检查更新")}
              aria-label={t("检查更新")}
              onClick={() => void checkUpdate(false)}
            >
              <RefreshCw aria-hidden />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title={t("退出 a4agent（关窗只是转入后台）")}
              aria-label={t("退出")}
              onClick={() => void quit()}
            >
              <LogOut aria-hidden />
            </Button>
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex items-center justify-between px-2 py-1">
              <span className="text-xs text-muted-foreground">{t("语言")}</span>
              <LangSeg />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start px-2 font-normal text-muted-foreground"
              onClick={() => void checkUpdate(false)}
            >
              <RefreshCw aria-hidden />
              {t("检查更新")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start px-2 font-normal text-muted-foreground"
              title={t("退出 a4agent（关窗只是转入后台）")}
              onClick={() => void quit()}
            >
              <LogOut aria-hidden />
              {t("退出")}
            </Button>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={quitPrompt !== null}
        onOpenChange={(open) => {
          if (!open) setQuitPrompt(null);
        }}
        title={t("退出")}
        description={quitPrompt ?? ""}
        confirmText={t("退出")}
        destructive
        onConfirm={() => void doQuit()}
      />
    </div>
  );
}
