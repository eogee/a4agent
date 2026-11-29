import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export interface ProviderOption {
  id: number;
  name: string;
  api_type: "anthropic" | "openai";
  native_responses: boolean;
  retired?: boolean;
}

export function ProviderPicker({
  providers,
  value,
  onChange,
}: {
  providers: ProviderOption[];
  value: number | null;
  onChange: (id: number) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const suffix = (provider: ProviderOption) => {
    if (provider.api_type !== "openai") return "";
    return provider.native_responses ? t("（原生Responses）") : t("（OpenAI）");
  };

  const selected = providers.find((provider) => provider.id === value) ?? null;
  const keyword = query.trim().toLowerCase();
  const visible = providers.filter((provider) => !provider.retired);
  const filtered = keyword
    ? visible.filter((provider) => provider.name.toLowerCase().includes(keyword))
    : visible;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-success focus-visible:shadow-[0_0_0_3px_rgba(22,186,170,0.18)]"
      >
        <span className={cn("truncate", !selected && "text-muted-foreground")}>
          {selected ? `${selected.name}${suffix(selected)}` : t("选择或搜索服务商")}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-[10px] border border-border bg-popover p-1 shadow-[0_12px_32px_rgba(23,26,31,.12)]">
          <Input
            autoFocus
            value={query}
            placeholder={t("搜索服务商")}
            className="h-8"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="mt-1">
            <OverlayScrollbar className="max-h-52" scrollClassName="p-0.5">
              {filtered.length ? (
                filtered.map((provider) => (
                    <button
                      key={provider.id}
                      type="button"
                      role="option"
                      aria-selected={provider.id === value}
                      onClick={() => {
                        onChange(provider.id);
                        setOpen(false);
                        setQuery("");
                      }}
                      className={cn(
                        "flex h-8 w-full items-center rounded-[6px] px-2.5 text-left text-sm hover:bg-muted",
                        provider.id === value && "bg-accent text-accent-foreground",
                      )}
                    >
                      <span className="truncate">
                        {provider.name}
                        {suffix(provider)}
                      </span>
                    </button>
                  ))
              ) : (
                <p className="px-2 py-2 text-sm text-muted-foreground">{t("没有匹配的服务商")}</p>
              )}
            </OverlayScrollbar>
          </div>
        </div>
      )}
    </div>
  );
}
