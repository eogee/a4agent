import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { cn } from "@/lib/utils";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export function Select({
  id,
  value,
  options,
  onChange,
  disabled,
  className,
}: {
  id?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const selected = options.find((option) => option.value === value);

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-success focus-visible:shadow-[0_0_0_2px_rgba(22,186,170,0.18)] disabled:opacity-50"
      >
        <span className="truncate">{selected?.label ?? ""}</span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-[10px] border border-border bg-popover p-1 shadow-[0_12px_32px_rgba(23,26,31,.12)]">
          <OverlayScrollbar className="max-h-56" scrollClassName="p-0.5">
            {options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                disabled={option.disabled}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={cn(
                  "flex h-8 w-full items-center rounded-[6px] px-2.5 text-left text-sm hover:bg-muted disabled:pointer-events-none disabled:opacity-40",
                  option.value === value && "bg-accent text-accent-foreground",
                )}
              >
                <span className="truncate">{option.label}</span>
              </button>
            ))}
          </OverlayScrollbar>
        </div>
      )}
    </div>
  );
}
