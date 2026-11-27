import { useState } from "react";
import { useI18n } from "@/i18n";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { cn } from "@/lib/utils";
import { Header } from "./Header";
import { Footer } from "./Footer";
import { TabPlaceholder } from "./TabPlaceholder";

const TABS = [
  { id: "configs", label: "配置方案", wf: "WF1" },
  { id: "providers", label: "供应商管理", wf: "WF1" },
  { id: "skills", label: "技能管理", wf: "WF2" },
  { id: "mcp", label: "MCP 管理", wf: "WF2" },
  { id: "llama", label: "本地模型", wf: "WF3" },
  { id: "tasks", label: "任务下发", wf: "WF4" },
  { id: "phone", label: "通知提醒", wf: "WF5" },
  { id: "devices", label: "设备互联", wf: "WF5" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function AppShell() {
  const { t } = useI18n();
  const [active, setActive] = useState<TabId>("configs");
  const current = TABS.find((tab) => tab.id === active) ?? TABS[0];

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <Header />

      <nav
        className="shrink-0 border-b border-border bg-card px-4"
        aria-label={t("主导航")}
      >
        <div role="tablist" className="scrollbar-none flex gap-1 overflow-x-auto">
          {TABS.map((tab) => {
            const selected = tab.id === active;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActive(tab.id)}
                className={cn(
                  "relative h-12 shrink-0 px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
                  selected
                    ? "font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-success"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(tab.label)}
              </button>
            );
          })}
        </div>
      </nav>

      <main className="min-h-0 flex-1">
        <OverlayScrollbar className="h-full" scrollClassName="px-6 py-5">
          <div className="mx-auto w-full max-w-[1200px]">
            <TabPlaceholder label={t(current.label)} wf={current.wf} />
          </div>
        </OverlayScrollbar>
      </main>

      <Footer />
    </div>
  );
}
