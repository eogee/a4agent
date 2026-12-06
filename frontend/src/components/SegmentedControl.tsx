import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

const SIZES = {
  xs: "h-6 px-2 text-[11px]",
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-4 text-sm",
} as const;

/** 分段切换：灰底槽 + 选中白底卡片（与站内卡片语言一致）。
 * kind="tabs" 用于页面级视图切换（tab 语义），"choice" 用于表单二/多选。 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  size = "sm",
  kind = "choice",
  ariaLabel,
  className,
}: {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  size?: keyof typeof SIZES;
  kind?: "choice" | "tabs";
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <div
      role={kind === "tabs" ? "tablist" : "group"}
      aria-label={ariaLabel}
      className={cn("inline-flex w-fit items-center gap-1 rounded-md bg-muted p-1", className)}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role={kind === "tabs" ? "tab" : undefined}
            aria-selected={kind === "tabs" ? active : undefined}
            aria-pressed={kind === "choice" ? active : undefined}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "rounded font-medium transition-[background-color,color,box-shadow] duration-150",
              SIZES[size],
              active
                ? "bg-card text-foreground shadow-sm ring-1 ring-border"
                : "text-muted-foreground hover:text-foreground",
              option.disabled && "cursor-not-allowed opacity-50 hover:text-muted-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
