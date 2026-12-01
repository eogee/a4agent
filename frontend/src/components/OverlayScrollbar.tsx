import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

const HIDE_DELAY_MS = 1000;
const THUMB_MIN = 24;

export type OverlayOrientation = "vertical" | "horizontal" | "both";

export function OverlayScrollbar({
  className,
  scrollClassName,
  orientation = "vertical",
  children,
}: {
  className?: string;
  scrollClassName?: string;
  orientation?: OverlayOrientation;
  children: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const thumbYRef = useRef<HTMLDivElement>(null);
  const thumbXRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragY = useRef<{ startY: number; startScroll: number; thumbH: number } | null>(null);
  const dragX = useRef<{ startX: number; startScroll: number; thumbW: number } | null>(null);
  const [active, setActive] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [scrollable, setScrollable] = useState({ y: false, x: false });

  const update = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight, scrollLeft, scrollWidth, clientWidth } = el;

    const canY = orientation !== "horizontal" && scrollHeight > clientHeight + 1;
    if (canY && thumbYRef.current) {
      const thumbH = Math.max(THUMB_MIN, Math.round((clientHeight / scrollHeight) * clientHeight));
      const trackH = clientHeight - thumbH;
      const y =
        scrollHeight - clientHeight > 0 ? (scrollTop / (scrollHeight - clientHeight)) * trackH : 0;
      thumbYRef.current.style.height = `${thumbH}px`;
      thumbYRef.current.style.transform = `translateY(${y}px)`;
    }

    const canX = orientation !== "vertical" && scrollWidth > clientWidth + 1;
    if (canX && thumbXRef.current) {
      const thumbW = Math.max(THUMB_MIN, Math.round((clientWidth / scrollWidth) * clientWidth));
      const trackW = clientWidth - thumbW;
      const x =
        scrollWidth - clientWidth > 0 ? (scrollLeft / (scrollWidth - clientWidth)) * trackW : 0;
      thumbXRef.current.style.width = `${thumbW}px`;
      thumbXRef.current.style.transform = `translateX(${x}px)`;
    }

    setScrollable((prev) => (prev.y === canY && prev.x === canX ? prev : { y: canY, x: canX }));
  }, [orientation]);

  const bump = useCallback(() => {
    setActive(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setActive(false), HIDE_DELAY_MS);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [update, children]);

  useEffect(() => {
    update();
  }, [update, scrollable]);

  useEffect(() => {
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, []);

  const onScroll = () => {
    bump();
    update();
  };

  const onThumbYDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    const thumb = thumbYRef.current;
    if (!el || !thumb) return;
    e.preventDefault();
    dragY.current = { startY: e.clientY, startScroll: el.scrollTop, thumbH: thumb.offsetHeight };
    thumb.setPointerCapture(e.pointerId);
  };
  const onThumbYMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    const drag = dragY.current;
    if (!el || !drag) return;
    const trackH = el.clientHeight - drag.thumbH;
    if (trackH <= 0) return;
    el.scrollTop =
      drag.startScroll + ((e.clientY - drag.startY) / trackH) * (el.scrollHeight - el.clientHeight);
  };
  const onThumbYUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragY.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const onThumbXDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    const thumb = thumbXRef.current;
    if (!el || !thumb) return;
    e.preventDefault();
    dragX.current = { startX: e.clientX, startScroll: el.scrollLeft, thumbW: thumb.offsetWidth };
    thumb.setPointerCapture(e.pointerId);
  };
  const onThumbXMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    const drag = dragX.current;
    if (!el || !drag) return;
    const trackW = el.clientWidth - drag.thumbW;
    if (trackW <= 0) return;
    el.scrollLeft =
      drag.startScroll + ((e.clientX - drag.startX) / trackW) * (el.scrollWidth - el.clientWidth);
  };
  const onThumbXUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragX.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const visible = active || hovered;

  return (
    <div
      className={cn("relative overflow-hidden", className)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className={cn(
          "scrollbar-none h-full w-full [max-height:inherit]",
          orientation === "vertical" && "overflow-y-auto overflow-x-hidden",
          orientation === "horizontal" && "overflow-x-auto overflow-y-hidden",
          orientation === "both" && "overflow-auto",
          scrollClassName,
        )}
      >
        {children}
      </div>

      {scrollable.y && (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute top-0 right-0 bottom-0 z-30 w-1.5 transition-opacity duration-200",
            visible ? "opacity-100" : "opacity-0",
          )}
        >
          <div
            ref={thumbYRef}
            className="pointer-events-auto w-full cursor-default rounded-full bg-foreground/30 hover:bg-foreground/50 active:bg-foreground/50"
            style={{ height: THUMB_MIN }}
            onPointerDown={onThumbYDown}
            onPointerMove={onThumbYMove}
            onPointerUp={onThumbYUp}
          />
        </div>
      )}

      {scrollable.x && (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute bottom-0 left-0 right-0 z-30 h-1.5 transition-opacity duration-200",
            visible ? "opacity-100" : "opacity-0",
          )}
        >
          <div
            ref={thumbXRef}
            className="pointer-events-auto h-full cursor-default rounded-full bg-foreground/30 hover:bg-foreground/50 active:bg-foreground/50"
            style={{ width: THUMB_MIN }}
            onPointerDown={onThumbXDown}
            onPointerMove={onThumbXMove}
            onPointerUp={onThumbXUp}
          />
        </div>
      )}
    </div>
  );
}
