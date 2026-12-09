import { useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

import type { HostStatusView } from "./types";

interface Props {
  status: HostStatusView | null;
  busy: boolean;
  onToggle: (on: boolean) => void;
  onPairingReset: () => void;
  onPairingForget: () => void;
}

const HOST_STATE: Record<string, { label: string; className: string }> = {
  unconfigured: { label: "未配置", className: "bg-muted text-muted-foreground" },
  stopped: { label: "已停止", className: "bg-muted text-muted-foreground" },
  starting: { label: "启动中", className: "bg-warning/10 text-warning" },
  running: { label: "运行中", className: "bg-accent text-accent-foreground" },
  error: { label: "错误", className: "bg-destructive/10 text-destructive" },
};

const RELAY_STATE: Record<string, string> = {
  connected: "已连接中转服务器",
  connecting: "正在连接中转服务器",
  offline: "中转服务器未连接",
};

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}

function CodeLine({ label, code }: { label: string; code: string | null }) {
  const { t } = useI18n();
  const onCopy = async () => {
    if (!code) return;
    toast((await copyText(code)) ? t("已复制") : t("复制失败，请手动选择"));
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn("font-mono text-lg tracking-[0.2em]", !code && "text-muted-foreground")}>
        {code || "------"}
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={!code}
        aria-label={`${t("复制")} ${label}`}
        onClick={() => void onCopy()}
      >
        <Copy className="size-3.5" />
        {t("复制")}
      </Button>
    </div>
  );
}

export function HostCard({ status, busy, onToggle, onPairingReset, onPairingForget }: Props) {
  const { t, fmt } = useI18n();
  const [toggling, setToggling] = useState(false);
  const state = status?.state || "stopped";
  const badge = HOST_STATE[state] ?? HOST_STATE.stopped;
  const running = state === "running" || state === "starting";
  const configured = Boolean(status?.configured);
  const disabled = busy || toggling || !configured;

  const toggle = (on: boolean) => {
    setToggling(true);
    try {
      onToggle(on);
    } finally {
      window.setTimeout(() => setToggling(false), 600);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{t("本机被控端（跨网）")}</h2>
        <span
          className={cn(
            "inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium",
            badge.className,
          )}
        >
          {t(badge.label)}
        </span>
        <span className="flex-1" />
        <label
          className={cn(
            "flex items-center gap-2 text-xs text-muted-foreground",
            !configured && "opacity-60",
          )}
        >
          <span>{t("允许远程控制")}</span>
          <Switch
            checked={running}
            disabled={disabled}
            onCheckedChange={(checked) => toggle(checked)}
          />
        </label>
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        {t("开启后，对方在「远程桌面」里输入本机的控制码即可连接；配对码只在首次连接或对端重置身份后需要")}
      </p>

      {running ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {t("已记住开启状态：应用启动时会自动恢复被控端")}
        </p>
      ) : null}

      {!configured ? (
        <div className="mt-3 rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          {t("尚未配置 Airhand 中转服务器：请先在任意设备的「远程桌面」连接对话框中填写中继地址与证书指纹，本机被控端才能上线")}
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{fmt("中转：{0}", status?.relay || "")}</span>
            <span>{t(RELAY_STATE[String(status?.codes?.relay || "")] || "等待中继连接")}</span>
            {status?.pid ? <span>PID {status.pid}</span> : null}
            {status?.adopted ? <span>{t("由本机遗留进程提供服务")}</span> : null}
          </div>
          <div className="rounded-md bg-muted/40 px-3 py-2">
            <CodeLine label={t("控制码")} code={status?.codes?.controlCode || null} />
            <div className="mt-1">
              <CodeLine label={t("配对码")} code={status?.codes?.pairingCode || null} />
            </div>
            {status?.codes?.pairingLocked ? (
              <div className="mt-1 text-xs text-warning">
                {t("配对已暂停（对方多次输入错误），可在下方更换配对码")}
              </div>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!running || busy}
                onClick={onPairingReset}
              >
                {t("更换配对码")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="text-destructive"
                disabled={!running || busy}
                onClick={onPairingForget}
              >
                {t("忘记已配对设备")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {status?.lastError ? (
        <div className="mt-2 rounded bg-destructive/5 px-2 py-1 text-xs break-all text-destructive">
          {status.lastError.message}
        </div>
      ) : null}

      {(status?.logTail || []).length > 0 && state !== "running" ? (
        <div className="mt-2 max-h-24 overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono text-[11px] leading-5 whitespace-pre-wrap text-muted-foreground">
          {(status?.logTail || []).slice(-6).map((line, index) => (
            <div key={index}>{line}</div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
