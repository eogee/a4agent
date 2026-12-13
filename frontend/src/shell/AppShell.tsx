import { useEffect, useState } from "react";
import { Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { PageHeader } from "@/components/PageHeader";
import { findNavItem, type NavIntent } from "@/config/nav";
import { ConfigsPage } from "@/features/configs/ConfigsPage";
import { DevicesPage } from "@/features/devices/DevicesPage";
import { LlamaPage } from "@/features/llama/LlamaPage";
import { McpPage } from "@/features/mcp/McpPage";
import { PhonePage } from "@/features/phone/PhonePage";
import { ProvidersPage } from "@/features/providers/ProvidersPage";
import { SkillsPage } from "@/features/skills/SkillsPage";
import { TaskPage } from "@/features/tasks/TaskPage";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { Footer } from "./Footer";
import { Sidebar } from "./Sidebar";
import { TabPlaceholder } from "./TabPlaceholder";
import { useInShell, WindowChrome } from "./WindowChrome";

export function AppShell() {
  const { t } = useI18n();
  const inShell = useInShell();
  // 页面历史栈：entries 记录访问过的页面，index 为当前位置，支持后退/前进
  const [history, setHistory] = useState({ entries: ["configs"], index: 0 });
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 900);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [intent, setIntent] = useState<NavIntent | undefined>(undefined);
  const active = history.entries[history.index];
  const canBack = history.index > 0;
  const canForward = history.index < history.entries.length - 1;
  const current = findNavItem(active);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 900) setCollapsed(true);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const navigate = (id: string, nextIntent?: NavIntent) => {
    // 重复点击当前页不新增历史；从中间位置访问会丢弃前进步
    setHistory((prev) => {
      if (prev.entries[prev.index] === id) return prev;
      const entries = [...prev.entries.slice(0, prev.index + 1), id];
      return { entries, index: entries.length - 1 };
    });
    setIntent(nextIntent);
    setDrawerOpen(false);
  };

  const stepHistory = (delta: number) => {
    if ((delta < 0 && !canBack) || (delta > 0 && !canForward)) return;
    setHistory((prev) => ({ ...prev, index: prev.index + delta }));
    // intent 是一次性动作指令（如打开新建面板），历史回放时丢弃
    setIntent(undefined);
    setDrawerOpen(false);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      event.preventDefault();
      stepHistory(event.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // stepHistory 仅依赖 canBack/canForward 与 setState，随其变化重绑即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canBack, canForward]);

  const content = (() => {
    if (active === "configs") {
      return (
        <ConfigsPage
          intent={intent}
          onConsumeIntent={() => setIntent(undefined)}
          onNavigate={navigate}
        />
      );
    }
    if (active === "providers") {
      return (
        <ProvidersPage
          startCreate={intent?.type === "providers-create-return"}
          returnToConfig={intent?.type === "providers-create-return"}
          onConsumeStart={() => setIntent(undefined)}
          onCreatedReturn={() => navigate("configs", { type: "configs-new" })}
        />
      );
    }
    if (active === "skills") return <SkillsPage />;
    if (active === "mcp") return <McpPage />;
    if (active === "llama") return <LlamaPage />;
    if (active === "tasks") return <TaskPage />;
    if (active === "phone") return <PhonePage />;
    if (active === "devices") return <DevicesPage />;
    return <TabPlaceholder wf={current.wf} />;
  })();

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      {inShell && (
        <WindowChrome
          canBack={canBack}
          canForward={canForward}
          onBack={() => stepHistory(-1)}
          onForward={() => stepHistory(1)}
        />
      )}

      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-3 md:hidden">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("打开导航")}
          onClick={() => setDrawerOpen(true)}
        >
          <Menu aria-hidden />
        </Button>
        <img src="/logo.png" alt="" className="size-5" />
        <span className="text-base font-semibold">a4agent</span>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            "hidden flex-col border-r border-border bg-card transition-[width] duration-200 md:flex",
            collapsed ? "w-14" : "w-60",
          )}
        >
          <Sidebar
            active={active}
            collapsed={collapsed}
            onNavigate={navigate}
            onToggleCollapsed={() => setCollapsed((value) => !value)}
            showHistory={!inShell}
            canBack={canBack}
            canForward={canForward}
            onBack={() => stepHistory(-1)}
            onForward={() => stepHistory(1)}
          />
        </aside>

        <main className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <OverlayScrollbar className="h-full">
              <div className="mx-auto w-full max-w-[1280px] px-4 pb-6 md:px-6">
                <PageHeader title={t(current.label)} description={t(current.description)} />
                {content}
              </div>
            </OverlayScrollbar>
          </div>
          <Footer />
        </main>
      </div>

      {drawerOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div
            className="absolute inset-0 bg-black/40"
            aria-hidden
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            className="absolute inset-y-0 left-0 z-50 flex w-60 flex-col border-r border-border bg-card shadow-xl"
            role="dialog"
            aria-modal="true"
          >
            <Sidebar
              active={active}
              collapsed={false}
              variant="drawer"
              onNavigate={navigate}
              onToggleCollapsed={() => undefined}
              onClose={() => setDrawerOpen(false)}
              showHistory={!inShell}
              canBack={canBack}
              canForward={canForward}
              onBack={() => stepHistory(-1)}
              onForward={() => stepHistory(1)}
            />
          </aside>
        </div>
      )}
    </div>
  );
}
