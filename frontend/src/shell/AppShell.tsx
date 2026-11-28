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

export function AppShell() {
  const { t } = useI18n();
  const [active, setActive] = useState("configs");
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 900);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [intent, setIntent] = useState<NavIntent | undefined>(undefined);
  const current = findNavItem(active);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 900) setCollapsed(true);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const navigate = (id: string, nextIntent?: NavIntent) => {
    setActive(id);
    setIntent(nextIntent);
    setDrawerOpen(false);
  };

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

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-border bg-card transition-[width] duration-200 md:flex",
          collapsed ? "w-14" : "w-60",
        )}
      >
        <Sidebar
          active={active}
          collapsed={collapsed}
          onNavigate={navigate}
          onToggleCollapsed={() => setCollapsed((value) => !value)}
        />
      </aside>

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
            />
          </aside>
        </div>
      )}

      <main
        className={cn(
          "flex min-h-0 flex-1 flex-col transition-[padding] duration-200",
          collapsed ? "md:pl-14" : "md:pl-60",
        )}
      >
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
  );
}
