import { useI18n } from "@/i18n";

export function TabPlaceholder({ label, wf }: { label: string; wf: string }) {
  const { fmt } = useI18n();
  return (
    <div className="flex min-h-[320px] flex-col items-center justify-center rounded-lg border border-dashed border-border bg-card px-6 py-16 text-center">
      <p className="text-sm font-medium">{label}</p>
      <p className="mt-2 text-sm text-muted-foreground">{fmt("该页将在 {0} 中迁移", wf)}</p>
    </div>
  );
}
