import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FeedbackDialog } from "@/features/feedback/FeedbackDialog";
import { VersionDialog } from "@/features/update/VersionDialog";
import { useI18n } from "@/i18n";
import { openExternal } from "@/lib/external";

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function Footer() {
  const { t, fmt } = useI18n();
  const [version, setVersion] = useState("");
  const [versionOpen, setVersionOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/status")
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { version?: string } | null) => {
        if (!cancelled && data?.version) setVersion(data.version);
      })
      .catch(() => {
        /* 状态接口不可用时版本显示占位 */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const copy = async (value: string) => {
    if (await copyText(value)) toast(fmt("已复制：{0}", value));
  };

  return (
    <>
      <footer className="flex min-h-9 shrink-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-1 border-t border-border bg-card px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <span className="font-medium text-foreground">a4agent</span>
          <button
            type="button"
            className="text-success-strong transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            title={t("版本与更新")}
            onClick={() => setVersionOpen(true)}
          >
            {version ? `v${version}` : "—"}
          </button>
        </span>
        <span aria-hidden>·</span>
        <a
          href="https://eogee.com"
          target="_blank"
          rel="noopener"
          onClick={(event) => {
            event.preventDefault();
            openExternal("https://eogee.com");
          }}
          className="transition-colors hover:text-foreground"
        >
          {t("官网 eogee.com")}
        </a>
        <span aria-hidden>·</span>
        <a
          href="https://eogee.com/article/83"
          target="_blank"
          rel="noopener"
          onClick={(event) => {
            event.preventDefault();
            openExternal("https://eogee.com/article/83");
          }}
          className="transition-colors hover:text-foreground"
        >
          {t("使用文档")}
        </a>
        <span aria-hidden>·</span>
        <a
          href="https://github.com/eogee/a4agent"
          target="_blank"
          rel="noopener"
          onClick={(event) => {
            event.preventDefault();
            openExternal("https://github.com/eogee/a4agent");
          }}
          className="transition-colors hover:text-foreground"
        >
          github.com/eogee/a4agent
        </a>
        <span aria-hidden>·</span>
        <button
          type="button"
          className="transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onClick={() => setFeedbackOpen(true)}
        >
          {t("问题反馈")}
        </button>
        <span aria-hidden>·</span>
        <button
          type="button"
          className="transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          title={t("复制邮箱")}
          onClick={() => void copy("eogee@qq.com")}
        >
          {t("邮箱")} eogee@qq.com
        </button>
        <span aria-hidden>·</span>
        <button
          type="button"
          className="transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          title={t("复制微信号")}
          onClick={() => void copy("eogee2022")}
        >
          {t("微信")} eogee2022
        </button>
      </footer>

      <VersionDialog open={versionOpen} onOpenChange={setVersionOpen} version={version} />
      <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} />
    </>
  );
}
