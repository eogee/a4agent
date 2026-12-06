import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { connectBaseUrl } from "./logic";
import type { StrataStatus } from "./types";

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

function CopyRow({
  label,
  value,
  onCopied,
}: {
  label: string;
  value: string;
  onCopied: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2 border-b border-border py-1.5 last:border-0">
      <span className="w-28 shrink-0 text-xs text-muted-foreground">{label}</span>
      <code className="min-w-0 flex-1 truncate text-xs" title={value}>
        {value || "—"}
      </code>
      <button
        type="button"
        className="shrink-0 text-xs text-success-strong hover:underline"
        onClick={async () => {
          await copyText(value);
          onCopied();
        }}
      >
        {t("复制")}
      </button>
    </div>
  );
}

export function StrataConnectCard({ status }: { status: StrataStatus }) {
  const { t } = useI18n();
  const baseUrl = connectBaseUrl(status.port);
  const modelName = status.model_name || t("运行配置中的模型名");
  const copied = () => toast(t("已复制"), { duration: 1200 });

  return (
    <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <h2 className="text-sm font-semibold">{t("接入参数")}</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("Strata 通过官方 serve 层提供 OpenAI 兼容接口，可直接用于 Claude Code、Codex 等客户端。")}
      </p>
      <div className="mt-2">
        <CopyRow label="Base URL" value={baseUrl} onCopied={copied} />
        <CopyRow label={t("模型名")} value={modelName} onCopied={copied} />
        <CopyRow label="API Key" value="api_key=false" onCopied={copied} />
        <CopyRow
          label={t("局域网地址")}
          value={
            status.host === "0.0.0.0"
              ? t("已监听 0.0.0.0，局域网可用本机 IP 访问同一端口")
              : t("未开放（在推理设置里把监听切到 0.0.0.0）")
          }
          onCopied={copied}
        />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        {t("服务默认不校验 API Key，客户端里把 Key 留空或随便填一个占位值即可。")}
      </p>
    </section>
  );
}
