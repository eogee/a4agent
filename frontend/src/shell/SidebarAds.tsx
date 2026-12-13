import { useEffect, useState } from "react";
import { useI18n } from "@/i18n";
import { openExternal } from "@/lib/external";
import { cn } from "@/lib/utils";

type SidebarAd = {
  href: string;
  image: { zh: string; en: string };
  alt: string;
};

// 与 eogee.com 文章侧边广告同一组素材与落地页；英文界面用英文版创意图
const ADS: SidebarAd[] = [
  {
    href: "https://eogee.com/activity/8",
    image: {
      zh: "/qoder-ambassador-sidebar.png",
      en: "/qoder-ambassador-sidebar-en.png",
    },
    alt: "EOGEE · Qoder 大使邀请礼",
  },
  {
    href: "https://eogee.com/activity/9",
    image: {
      zh: "/tencent-cloud-welfare-sidebar.png",
      en: "/tencent-cloud-welfare-sidebar-en.png",
    },
    alt: "EOGEE · 腾讯云新用户上云福利",
  },
  {
    href: "https://eogee.com/zhishu",
    image: {
      zh: "/zhishu-sidebar.png",
      en: "/zhishu-sidebar-en.png",
    },
    alt: "知枢 · 垂域自生长知识底座构建平台",
  },
];

const ROTATE_MS = 5000;

export function SidebarAds({ className }: { className?: string }) {
  const { t, lang } = useI18n();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      setIndex((current) => (current + 1) % ADS.length);
    }, ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [paused]);

  const ad = ADS[index];

  return (
    <div
      className={cn(className)}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <a
        href={ad.href}
        target="_blank"
        rel="noopener"
        onClick={(event) => {
          event.preventDefault();
          openExternal(ad.href);
        }}
        aria-label={t(ad.alt)}
        title={t(ad.alt)}
        className="block overflow-hidden rounded-xl border border-border bg-card shadow-[0_2px_12px_rgba(0,0,0,0.06)] transition-opacity hover:opacity-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <img
          src={ad.image[lang]}
          alt={t(ad.alt)}
          loading="lazy"
          className="block aspect-video w-full object-cover"
        />
      </a>
      <div className="mt-1.5 flex items-center justify-center gap-1.5">
        {ADS.map((item, dot) => (
          <button
            key={item.href}
            type="button"
            aria-label={`${dot + 1} / ${ADS.length}`}
            aria-current={dot === index ? "true" : undefined}
            onClick={() => setIndex(dot)}
            className={cn(
              "size-1.5 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              dot === index ? "bg-foreground/50" : "bg-border hover:bg-muted-foreground/40",
            )}
          />
        ))}
      </div>
    </div>
  );
}
