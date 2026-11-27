import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function EmptyState({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-32 items-center justify-center rounded-lg border border-dashed border-border bg-card px-6 py-10 text-sm text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}
