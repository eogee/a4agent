import { useEffect, useState, type ReactNode } from "react";
import { Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { matchTokens as matchTokensImpl } from "./search";

export const TOOL_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  dsh: "DSH",
  zcode: "ZCode",
  pi: "Pi",
  qoder: "Qoder",
  opencode: "OpenCode",
  workbuddy: "WorkBuddy",
  trae: "TRAE",
};

export const SKILL_TOOLS = [
  "qoder",
  "dsh",
  "zcode",
  "pi",
  "codex",
  "claude",
  "opencode",
  "workbuddy",
  "trae",
];

export const MCP_TOOLS = [
  "qoder",
  "dsh",
  "zcode",
  "pi",
  "codex",
  "claude",
  "opencode",
  "workbuddy",
];

export const MCP_PROJECT_TOOLS = ["zcode", "pi", "codex", "claude", "opencode"];

const TOOL_STYLES: Record<string, string> = {
  claude: "bg-secondary text-secondary-foreground",
  codex: "bg-secondary text-secondary-foreground",
  dsh: "bg-secondary text-secondary-foreground",
  zcode: "bg-secondary text-secondary-foreground",
  pi: "bg-secondary text-secondary-foreground",
  qoder: "bg-tool-qoder-soft text-tool-qoder",
  opencode: "bg-secondary text-secondary-foreground",
  workbuddy: "bg-secondary text-secondary-foreground",
  trae: "bg-muted text-muted-foreground",
};

export function ToolBadge({ tool, className }: { tool: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium",
        TOOL_STYLES[tool] ?? "bg-muted text-muted-foreground",
        className,
      )}
    >
      {TOOL_LABELS[tool] ?? tool}
    </span>
  );
}

export function useDebouncedValue<T>(value: T, delay = 120): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function matchTokens(haystack: string[], query: string): boolean {
  return matchTokensImpl(haystack, query);
}

export function scopeLabel(
  scope: string,
  project: string | null | undefined,
  t: (text: string) => string,
): string {
  return scope === "global" ? t("全局") : project ?? "";
}

export function SearchBox({
  value,
  onChange,
  placeholder,
  title,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  title?: string;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <div className={cn("relative w-full min-w-48 max-w-72", className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <Input
        value={value}
        title={title}
        placeholder={placeholder}
        className="h-8 pl-8 pr-8 text-sm"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onChange("");
        }}
      />
      {value && (
        <button
          type="button"
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
          aria-label={t("清空搜索")}
          onClick={() => onChange("")}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}

export function SegControl<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex w-fit items-center rounded-md border border-border p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-6 rounded px-2.5 text-xs transition-colors",
            value === option.value
              ? "bg-accent font-medium text-accent-foreground"
              : "text-muted-foreground hover:bg-muted",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export interface MigrationAggregate {
  migrated: number;
  skipped: number;
  conflicts_trashed: number;
  failed: number;
}

export interface MigrationTask {
  label: string;
  run: () => Promise<MigrationAggregate>;
}

export interface BusyState {
  title: string;
  current: number;
  total: number;
  label: string;
}

export function useMigrationRunner() {
  const [busy, setBusy] = useState<BusyState | null>(null);

  const run = async (
    title: string,
    tasks: MigrationTask[],
    onDone: (aggregate: MigrationAggregate) => void,
  ) => {
    const total = tasks.length;
    let aggregate: MigrationAggregate = { migrated: 0, skipped: 0, conflicts_trashed: 0, failed: 0 };
    for (let index = 0; index < tasks.length; index++) {
      setBusy({ title, current: index + 1, total, label: tasks[index].label });
      try {
        const result = await tasks[index].run();
        aggregate = {
          migrated: aggregate.migrated + (result.migrated || 0),
          skipped: aggregate.skipped + (result.skipped || 0),
          conflicts_trashed: aggregate.conflicts_trashed + (result.conflicts_trashed || 0),
          failed: aggregate.failed + (result.failed || 0),
        };
      } catch {
        aggregate = { ...aggregate, failed: aggregate.failed + 1 };
      }
    }
    setBusy(null);
    onDone(aggregate);
  };

  return { busy, run };
}

export function BusyOverlay({ state }: { state: BusyState | null }) {
  if (!state) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45">
      <div className="w-[min(440px,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 shadow-xl">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Loader2 className="size-4 animate-spin text-success-strong" aria-hidden />
          {state.title}
        </div>
        <p className="mt-2 truncate text-sm text-muted-foreground" title={state.label}>
          {state.label}
        </p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-success transition-[width]"
            style={{ width: `${state.total ? (state.current / state.total) * 100 : 0}%` }}
          />
        </div>
        <p className="mt-1 text-right text-xs text-muted-foreground">
          {state.current} / {state.total}
        </p>
      </div>
    </div>
  );
}

export function CardShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <article className={cn("rounded-lg border border-border bg-card p-4 shadow-sm", className)}>
      {children}
    </article>
  );
}

export function StatusBadge({ status, detail }: { status: string; detail?: string }) {
  const { t, fmt } = useI18n();
  const success = status === "success";
  return (
    <span
      title={success ? undefined : detail}
      className={cn(
        "inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium",
        success && "bg-accent text-accent-foreground",
        !success && "bg-destructive/10 text-destructive",
      )}
    >
      {success ? t("成功") : fmt("失败：{0}", detail || "")}
    </span>
  );
}
