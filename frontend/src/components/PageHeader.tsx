import type { ReactNode } from "react";

/**
 * 页头（frontend-ui-standards §1）：内容滚动容器内 sticky top-0，
 * 滚动量为 0 时即贴顶、全程零位移；底色铺满内容区遮住滚过内容。
 */
export function PageHeader({
  title,
  description,
  toolbar,
}: {
  title: string;
  description?: string;
  toolbar?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-20 -mx-4 bg-background px-4 pt-3.5 pb-6 md:-mx-6 md:px-6">
      <h1 className="text-2xl font-semibold leading-tight text-foreground">{title}</h1>
      {description ? <p className="mt-2 text-sm text-muted-foreground">{description}</p> : null}
      {toolbar ? <div className="mt-4">{toolbar}</div> : null}
    </header>
  );
}
