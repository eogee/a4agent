import { useI18n } from "@/i18n";

export function TabPlaceholder({ wf }: { wf: string }) {
  const { fmt } = useI18n();
  return (
    <div className="flex min-h-[280px] items-center justify-center rounded-lg border border-dashed border-border bg-card px-6 py-12 text-sm text-muted-foreground">
      {fmt("该页将在 {0} 中迁移", wf)}
    </div>
  );
}
