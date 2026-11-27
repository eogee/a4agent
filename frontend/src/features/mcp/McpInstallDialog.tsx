import { useEffect, useState } from "react";
import { toast } from "sonner";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import { apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { MCP_TOOLS, TOOL_LABELS } from "@/features/inventory/shared";
import type { McpDiscover, McpImportResult } from "./types";

function parseLines(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  text.split(/\r?\n/).forEach((line) => {
    const index = line.indexOf("=");
    if (index <= 0) return;
    const key = line.slice(0, index).trim();
    if (key) result[key] = line.slice(index + 1).trim();
  });
  return result;
}

const TRANSPORT_LABELS: Record<string, string> = {
  stdio: "stdio",
  http: "HTTP（streamable）",
  sse: "SSE",
};

export function McpInstallDialog({
  open,
  onOpenChange,
  data,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: McpDiscover | null;
  onDone: () => void;
}) {
  const { t, fmt } = useI18n();
  const [mode, setMode] = useState<"json" | "form">("form");
  const [tool, setTool] = useState("claude");
  const [transport, setTransport] = useState("stdio");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [envText, setEnvText] = useState("");
  const [url, setUrl] = useState("");
  const [headersText, setHeadersText] = useState("");
  const [description, setDescription] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [saving, setSaving] = useState(false);

  const capability = data?.capability[tool] ?? ["stdio"];

  useEffect(() => {
    if (!open) return;
    setMode("form");
    setTool("claude");
    setTransport("stdio");
    setName("");
    setCommand("");
    setArgs("");
    setEnvText("");
    setUrl("");
    setHeadersText("");
    setDescription("");
    setJsonText("");
  }, [open]);

  const changeTool = (next: string) => {
    setTool(next);
    const allowed = data?.capability[next] ?? ["stdio"];
    if (!allowed.includes(transport)) setTransport(allowed[0] ?? "stdio");
  };

  const submit = async () => {
    if (mode === "json") {
      if (!jsonText.trim()) {
        toast(t("请粘贴 JSON 配置"));
        return;
      }
      setSaving(true);
      try {
        const result = await apiSend<McpImportResult>("/mcp/servers/import", "POST", {
          scope: "global",
          tool,
          project: null,
          config_json: jsonText,
        });
        if (result.failed.length) {
          toast(
            fmt(
              "成功安装 {0} 个，失败 {1} 个：{2}",
              result.installed.length,
              result.failed.length,
              result.failed.map((item) => `${item.name}（${item.error}）`).join("；"),
            ),
            { duration: 4200 },
          );
        } else {
          toast(fmt("已安装 {0} 个 MCP server", result.installed.length));
        }
        onOpenChange(false);
        onDone();
      } catch (error) {
        toast(errorMessage(error, fmt));
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!name.trim()) {
      toast(t("请填写名称"));
      return;
    }
    const body: Record<string, unknown> = {
      scope: "global",
      tool,
      project: null,
      name: name.trim(),
      transport,
      description: description.trim(),
    };
    if (transport === "stdio") {
      body.command = command.trim();
      body.args = args.trim() ? args.trim().split(/\s+/) : [];
      body.env = parseLines(envText);
    } else {
      body.url = url.trim();
      body.headers = parseLines(headersText);
    }
    setSaving(true);
    try {
      await apiSend("/mcp/servers", "POST", body);
      toast(t("已安装到全局配置"));
      onOpenChange(false);
      onDone();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("安装 MCP")}</DialogTitle>
        </DialogHeader>
        <OverlayScrollbar className="max-h-[60vh]" scrollClassName="pr-1">
          <div className="space-y-3">
            <div className="flex w-fit items-center rounded-md border border-border p-0.5">
              {(["form", "json"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                  className={
                    mode === value
                      ? "h-6 rounded bg-accent px-2.5 text-xs font-medium text-accent-foreground"
                      : "h-6 rounded px-2.5 text-xs text-muted-foreground hover:bg-muted"
                  }
                >
                  {value === "form" ? t("表单填写") : t("粘贴 JSON")}
                </button>
              ))}
            </div>

            <div className="space-y-1.5">
              <span className="text-sm font-medium">{t("安装到")}</span>
              <select
                value={tool}
                onChange={(event) => changeTool(event.target.value)}
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/35"
              >
                {MCP_TOOLS.map((item) => (
                  <option key={item} value={item}>
                    {TOOL_LABELS[item] ?? item}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">{t("安装到全局配置（项目级请在迁移里选择）")}</p>
            </div>

            {mode === "json" ? (
              <div className="space-y-1.5">
                <Textarea
                  rows={10}
                  value={jsonText}
                  placeholder={t("粘贴 mcpServers JSON（支持顶层 mcpServers、字典或单个 server 对象）")}
                  onChange={(event) => setJsonText(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t("JSON 非法会整体失败；单条失败不影响其它条目。")}</p>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor="mcp-name">{t("名称")}</label>
                  <Input
                    id="mcp-name"
                    value={name}
                    placeholder={t("如：filesystem")}
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <span className="text-sm font-medium">{t("传输")}</span>
                  <select
                    value={transport}
                    onChange={(event) => setTransport(event.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/35"
                  >
                    {capability.map((item) => (
                      <option key={item} value={item}>
                        {TRANSPORT_LABELS[item] ?? item}
                      </option>
                    ))}
                  </select>
                </div>
                {transport === "stdio" ? (
                  <>
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium" htmlFor="mcp-command">{t("启动命令")}</label>
                      <Input
                        id="mcp-command"
                        value={command}
                        placeholder="npx"
                        onChange={(event) => setCommand(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium" htmlFor="mcp-args">{t("参数（空格分隔）")}</label>
                      <Input
                        id="mcp-args"
                        value={args}
                        placeholder="-y @modelcontextprotocol/server-filesystem C:\\"
                        onChange={(event) => setArgs(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium" htmlFor="mcp-env">{t("环境变量（每行 KEY=VALUE）")}</label>
                      <Textarea
                        id="mcp-env"
                        rows={3}
                        value={envText}
                        onChange={(event) => setEnvText(event.target.value)}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium" htmlFor="mcp-url">{t("服务地址")}</label>
                      <Input
                        id="mcp-url"
                        value={url}
                        placeholder="https://example.com/mcp"
                        onChange={(event) => setUrl(event.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium" htmlFor="mcp-headers">{t("请求头（每行 KEY=VALUE）")}</label>
                      <Textarea
                        id="mcp-headers"
                        rows={3}
                        value={headersText}
                        onChange={(event) => setHeadersText(event.target.value)}
                      />
                    </div>
                  </>
                )}
                <div className="space-y-1.5">
                  <label className="text-sm font-medium" htmlFor="mcp-desc">{t("介绍（可选）")}</label>
                  <Textarea
                    id="mcp-desc"
                    rows={2}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                  />
                </div>
              </>
            )}
          </div>
        </OverlayScrollbar>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("取消")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={saving}>
            {t("安装")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
