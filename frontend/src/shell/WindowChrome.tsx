import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import { ArrowLeft, ArrowRight, Copy, Minus, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

function shellApi() {
  return window.pywebview?.api;
}

/** 桌面壳（pywebview）内为 true；浏览器形态下自绘窗口控制条整体不渲染。 */
export function useInShell(): boolean {
  const [inShell, setInShell] = useState(() => Boolean(shellApi()));
  useEffect(() => {
    // finish.js 可能在挂载前就已注入完成，effect 里补查一次，避免错过 ready 事件
    if (shellApi()) setInShell(true);
    const onReady = () => setInShell(true);
    window.addEventListener("pywebviewready", onReady);
    return () => window.removeEventListener("pywebviewready", onReady);
  }, []);
  return inShell;
}

const RESIZE_EDGES: Array<{ edge: string; className: string }> = [
  { edge: "top", className: "inset-x-0 top-0 h-1 cursor-ns-resize" },
  { edge: "bottom", className: "inset-x-0 bottom-0 h-1 cursor-ns-resize" },
  { edge: "left", className: "inset-y-0 left-0 w-1 cursor-ew-resize" },
  { edge: "right", className: "inset-y-0 right-0 w-1 cursor-ew-resize" },
  { edge: "topleft", className: "left-0 top-0 size-2 cursor-nwse-resize" },
  { edge: "topright", className: "right-0 top-0 size-2 cursor-nesw-resize" },
  { edge: "bottomleft", className: "bottom-0 left-0 size-2 cursor-nesw-resize" },
  { edge: "bottomright", className: "bottom-0 right-0 size-2 cursor-nwse-resize" },
];

/**
 * 无边框主窗口的自绘标题栏：左前进/后退、中间拖动区、右最小化/最大化/关闭。
 * 拖动与边缘缩放经原生 NC 命中测试交给系统处理，手感与原生标题栏一致。
 */
export function WindowChrome({
  canBack,
  canForward,
  onBack,
  onForward,
}: {
  canBack: boolean;
  canForward: boolean;
  onBack: () => void;
  onForward: () => void;
}) {
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(false);

  const refreshState = useCallback(() => {
    void shellApi()
      ?.window_state?.()
      .then((state) => {
        if (state?.ok) setMaximized(Boolean(state.maximized));
      });
  }, []);

  useEffect(() => {
    refreshState();
    window.addEventListener("resize", refreshState);
    return () => window.removeEventListener("resize", refreshState);
  }, [refreshState]);

  const toggleMaximize = async () => {
    const state = await shellApi()?.window_toggle_maximize?.();
    if (state?.ok) setMaximized(Boolean(state.maximized));
  };

  const onDragMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.detail === 2) {
      void toggleMaximize();
      return;
    }
    void shellApi()?.start_window_drag?.();
  };

  const startResize = (edge: string) => (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    void shellApi()?.start_window_resize?.(edge);
  };

  const chromeButton = "flex w-11 items-center justify-center text-muted-foreground transition-colors";

  return (
    <>
      <header className="relative z-40 flex h-8 shrink-0 select-none items-stretch border-b border-border bg-card">
        <div className="flex items-center gap-0.5 px-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            disabled={!canBack}
            title={`${t("后退")} (Alt+←)`}
            aria-label={t("后退")}
            onClick={onBack}
          >
            <ArrowLeft aria-hidden />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            disabled={!canForward}
            title={`${t("前进")} (Alt+→)`}
            aria-label={t("前进")}
            onClick={onForward}
          >
            <ArrowRight aria-hidden />
          </Button>
        </div>

        <div className="flex-1" onMouseDown={onDragMouseDown} />

        <div className="flex items-stretch">
          <button
            type="button"
            className={cn(chromeButton, "hover:bg-muted hover:text-foreground")}
            title={t("最小化")}
            aria-label={t("最小化")}
            onClick={() => void shellApi()?.window_minimize?.()}
          >
            <Minus className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            className={cn(chromeButton, "hover:bg-muted hover:text-foreground")}
            title={maximized ? t("向下还原") : t("最大化")}
            aria-label={maximized ? t("向下还原") : t("最大化")}
            onClick={() => void toggleMaximize()}
          >
            {maximized ? (
              <Copy className="size-3.5" aria-hidden />
            ) : (
              <Square className="size-3.5" aria-hidden />
            )}
          </button>
          <button
            type="button"
            className={cn(chromeButton, "hover:bg-destructive hover:text-destructive-foreground")}
            title={t("关闭窗口")}
            aria-label={t("关闭窗口")}
            onClick={() => void shellApi()?.window_close?.()}
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      </header>

      {!maximized && (
        <div aria-hidden>
          {RESIZE_EDGES.map(({ edge, className }) => (
            <div
              key={edge}
              className={cn("fixed z-[60]", className)}
              onMouseDown={startResize(edge)}
            />
          ))}
        </div>
      )}
    </>
  );
}
