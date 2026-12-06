import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import type { StrataLogLine } from "./types";

export function StrataLogPanel({ lines }: { lines: StrataLogLine[] }) {
  const { t, fmt } = useI18n();
  const [autoScroll, setAutoScroll] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useEffect(() => {
    if (autoScroll) scrollToBottom();
  }, [lines, autoScroll]);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el || !autoScroll) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance > 48) setAutoScroll(false);
  };

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{t("运行日志")}</h2>
        <span className="text-xs text-muted-foreground">{fmt("共 {0} 行", lines.length)}</span>
        <span className="flex-1" />
        {!autoScroll && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              setAutoScroll(true);
              scrollToBottom();
            }}
          >
            {t("回到最新")}
          </Button>
        )}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Switch
            checked={autoScroll}
            onCheckedChange={(checked) => {
              setAutoScroll(checked);
              if (checked) scrollToBottom();
            }}
            aria-label={t("自动滚动")}
          />
          {t("自动滚动")}
        </label>
      </div>
      <div
        ref={boxRef}
        onScroll={onScroll}
        className="scrollbar-none mt-2 h-64 overflow-y-auto rounded-md bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap"
      >
        {lines.length ? (
          lines.map((line) => (
            <div key={line.id} className="break-all">
              {line.text}
            </div>
          ))
        ) : (
          <span className="text-muted-foreground">{t("暂无日志")}</span>
        )}
      </div>
    </section>
  );
}
