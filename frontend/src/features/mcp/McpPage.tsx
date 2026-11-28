import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import {
  CardShell,
  SegControl,
  SearchBox,
  TOOL_LABELS,
  ToolBadge,
  matchTokens,
  useDebouncedValue,
} from "@/features/inventory/shared";
import { McpInstallDialog } from "./McpInstallDialog";
import { McpLogsDialog } from "./McpLogsDialog";
import { McpMigrateDialog } from "./McpMigrateDialog";
import { McpTrashDialog } from "./McpTrashDialog";
import type { McpCopy, McpDiscover, McpGroup, McpProject } from "./types";

const SOURCE_LABELS: Record<string, string> = {
  custom: "自定义",
  config: "配置",
  builtin: "内置",
  npm: "npm",
};

function McpDetailsDialog({
  copy,
  onOpenChange,
}: {
  copy: McpCopy | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const [detail, setDetail] = useState<McpCopy | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!copy) return;
    setDetail(null);
    setError("");
    const query = new URLSearchParams({
      scope: copy.scope,
      tool: copy.tool,
      name: copy.name,
    });
    if (copy.project) query.set("project", copy.project);
    apiGet<McpCopy>(`/mcp/content?${query.toString()}`)
      .then(setDetail)
      .catch((err) => setError(errorMessage(err, fmt)));
  }, [copy]);

  const rows = detail
    ? [
        [t("名称"), detail.name],
        [t("传输"), detail.transport],
        ...(detail.transport === "stdio"
          ? [[t("启动命令"), [detail.command, ...(detail.args ?? [])].filter(Boolean).join(" ")]]
          : [[t("服务地址"), detail.url ?? ""]]),
        [t("环境变量"), Object.keys(detail.env ?? {}).join(", ") || t("无")],
        [t("请求头"), Object.keys(detail.headers ?? {}).join(", ") || t("无")],
        [t("配置路径"), detail.path],
        [t("介绍"), detail.description || t("无")],
        ...(detail.extra && Object.keys(detail.extra).length
          ? [[t("其它"), JSON.stringify(detail.extra)]]
          : []),
      ]
    : [];

  return (
    <Dialog open={copy !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[680px]">
        <DialogHeader>
          <DialogTitle>{t("MCP 详情")}</DialogTitle>
        </DialogHeader>
        <OverlayScrollbar className="max-h-[56vh] rounded-md border border-border bg-card" scrollClassName="p-3">
          {error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : !detail ? (
            <p className="text-sm text-muted-foreground">{t("加载中…")}</p>
          ) : (
            <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 text-sm">
              {rows.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 break-all">{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </OverlayScrollbar>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("关闭")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function McpDescriptionDialog({
  group,
  onOpenChange,
  onSaved,
}: {
  group: McpGroup | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { t, fmt } = useI18n();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (group) setText(group.custom_description || "");
  }, [group]);

  const save = async () => {
    if (!group) return;
    setSaving(true);
    try {
      await apiSend("/mcp/descriptions", "PUT", { name: group.name, description: text.trim() });
      toast(t("已保存"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={group !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{fmt("介绍「{0}」", group?.name ?? "")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t("介绍按 server 名共享，所有端同一份；留空即清除。")}</p>
          <Textarea
            rows={5}
            maxLength={500}
            value={text}
            placeholder={t("这个 MCP server 是做什么的？")}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("取消")}
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function McpPage() {
  const { t, fmt } = useI18n();
  const [data, setData] = useState<McpDiscover | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [view, setView] = useState<"global" | "project">("global");
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query);

  const [installOpen, setInstallOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [migrateGroup, setMigrateGroup] = useState<McpGroup | null>(null);
  const [detailCopy, setDetailCopy] = useState<McpCopy | null>(null);
  const [descGroup, setDescGroup] = useState<McpGroup | null>(null);
  const [deleteCopy, setDeleteCopy] = useState<McpCopy | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (force = false) => {
    setError("");
    try {
      const data = await apiGet<McpDiscover>(`/mcp/discover${force ? "?refresh=1" : ""}`);
      setData(data);
      try {
        localStorage.setItem("a4agent.mcp.snapshot", JSON.stringify(data));
      } catch {
        /* 快照写失败不影响本次展示 */
      }
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setLoading(false);
    }
  }, [fmt]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("a4agent.mcp.snapshot");
      if (raw) {
        setData(JSON.parse(raw) as McpDiscover);
        setLoading(false);
      }
    } catch {
      /* 快照损坏按无缓存处理 */
    }
    void load();
  }, []);

  const q = debounced.trim();
  const globalMatches = useMemo(
    () =>
      (data?.global ?? []).filter((group) =>
        matchTokens([group.name, group.description], q),
      ),
    [data, q],
  );
  const projectMatches = useMemo(
    () =>
      (data?.projects ?? [])
        .map((project) => ({
          ...project,
          servers: project.servers.filter((group) =>
            matchTokens([group.name, group.description, project.project, project.root], q),
          ),
        }))
        .filter((project) => project.servers.length > 0),
    [data, q],
  );
  const projectMatchCount = projectMatches.reduce((sum, project) => sum + project.servers.length, 0);

  const removeCopy = async () => {
    if (!deleteCopy) return;
    setDeleting(true);
    try {
      const result = await apiSend<{ message?: string }>("/mcp/delete", "POST", {
        scope: deleteCopy.scope,
        tool: deleteCopy.tool,
        project: deleteCopy.project,
        name: deleteCopy.name,
      });
      toast(result.message || t("已移入回收站（30 天内可恢复）"));
      setDeleteCopy(null);
      await load();
    } catch (err) {
      toast(errorMessage(err, fmt));
    } finally {
      setDeleting(false);
    }
  };

  const renderCard = (group: McpGroup) => (
    <CardShell key={`${group.name}-${group.ends.join(",")}`}>
      <div className="flex flex-wrap items-center gap-1">
        {group.ends.map((tool) => (
          <ToolBadge key={tool} tool={tool} />
        ))}
        {group.end_count > 1 && (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
            {fmt("{0} 端存在", group.end_count)}
          </span>
        )}
        {group.read_only ? (
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
            {t("只读缓存")}
          </span>
        ) : (
          <span className="rounded bg-accent px-1.5 py-0.5 text-[11px] text-accent-foreground">
            {group.transport}
          </span>
        )}
      </div>
      <h3 className="mt-2 truncate text-base font-semibold" title={group.name}>{group.name}</h3>
      <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground" title={group.description || undefined}>
        {group.description || t("可点「介绍」补充")}
        {SOURCE_LABELS[group.description_source] && (
          <span className="ml-1 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
            {t(SOURCE_LABELS[group.description_source])}
          </span>
        )}
      </p>
      <div className="mt-2 space-y-1">
        {group.copies.map((copy) => (
          <div key={`${copy.tool}-${copy.scope}-${copy.project ?? ""}-${copy.path}`} className="flex items-center gap-1.5 text-xs">
            <ToolBadge tool={copy.tool} />
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={copy.path}>
              {copy.read_only
                ? t("运行时缓存（无连接配置）")
                : copy.transport === "stdio"
                  ? [copy.command, ...(copy.args ?? [])].filter(Boolean).join(" ")
                  : copy.url}
            </span>
            {!!Object.keys(copy.env ?? {}).length && (
              <span className="shrink-0 text-muted-foreground">{fmt("环境变量 {0}", Object.keys(copy.env).length)}</span>
            )}
            <button
              type="button"
              className="shrink-0 text-success-strong hover:underline"
              onClick={() => setDetailCopy(copy)}
            >
              {t("详情")}
            </button>
            {!copy.read_only && (
              <button
                type="button"
                className="shrink-0 text-destructive hover:underline"
                onClick={() => setDeleteCopy(copy)}
              >
                {t("删除")}
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {!group.read_only && group.copies.some((copy) => !copy.read_only) && (
          <Button type="button" size="sm" variant="outline" onClick={() => setMigrateGroup(group)}>
            {t("迁移…")}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => setDescGroup(group)}>
          {t("介绍")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!group.copies.length}
          onClick={() => setDetailCopy(group.copies[0] ?? null)}
        >
          {t("预览")}
        </Button>
      </div>
    </CardShell>
  );

  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 shadow-sm">
        <SegControl
          value={view}
          options={[
            { value: "global", label: t("全局视图") },
            { value: "project", label: t("项目视图") },
          ]}
          onChange={setView}
        />
        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder={t("搜索名称、描述或项目文件夹")}
          title={t("按 MCP 名称、描述、项目文件夹名或根路径搜索")}
        />
        <span className="flex-1" />
        <button type="button" className="text-xs text-success-strong hover:underline" onClick={() => setLogsOpen(true)}>
          {t("迁移日志")}
        </button>
        <Button type="button" size="xs" variant="outline" onClick={() => setTrashOpen(true)}>
          {t("回收站")}
        </Button>
        <Button type="button" size="xs" onClick={() => setInstallOpen(true)}>
          {t("安装 MCP")}
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={loading} onClick={() => void load(true)}>
          {t("刷新")}
        </Button>
      </section>

      {loading ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          <p>{t("加载中…")}</p>
          <p className="mt-2 text-xs">{t("首次发现需要联网查询 npm 描述，可能耗时较久，请稍候。")}</p>
        </div>
      ) : error ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-destructive">
          {error}
        </div>
      ) : view === "global" ? (
        globalMatches.length ? (
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {globalMatches.map(renderCard)}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
            {q ? (
              <>
                <p>{fmt("没有匹配「{0}」的 MCP", q)}</p>
                {projectMatchCount > 0 && (
                  <button type="button" className="mt-2 text-success-strong hover:underline" onClick={() => setView("project")}>
                    {fmt("项目视图中有 {0} 个匹配，切换到项目视图", projectMatchCount)}
                  </button>
                )}
              </>
            ) : (
              <>
                <p>{t("各端的全局配置还没有 MCP server")}</p>
                <p className="mt-2 text-xs break-all">{Object.values(data?.roots ?? {}).join(" · ")}</p>
              </>
            )}
          </div>
        )
      ) : projectMatches.length ? (
        <div className="space-y-4">
          {projectMatches.map((project) => (
            <section key={project.project} className="rounded-lg border border-border bg-card p-4 shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold">{project.project}</h2>
                {project.source !== "root" && (
                  <span className="rounded bg-accent px-1.5 py-0.5 text-[11px] text-accent-foreground">
                    {t("自动发现")}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={project.root}>
                  {project.root}
                </span>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                {project.servers.map(renderCard)}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
          {q ? (
            <>
              <p>{fmt("没有匹配「{0}」的 MCP", q)}</p>
              {globalMatches.length > 0 && (
                <button type="button" className="mt-2 text-success-strong hover:underline" onClick={() => setView("global")}>
                  {fmt("全局视图中有 {0} 个匹配，切换到全局视图", globalMatches.length)}
                </button>
              )}
            </>
          ) : (
            <p>{t("还没有发现任何项目 MCP server，可在技能页「项目来源」中管理扫描范围")}</p>
          )}
        </div>
      )}

      <McpInstallDialog open={installOpen} onOpenChange={setInstallOpen} data={data} onDone={() => void load()} />
      <McpLogsDialog open={logsOpen} onOpenChange={setLogsOpen} />
      <McpTrashDialog open={trashOpen} onOpenChange={setTrashOpen} onChanged={() => void load()} />
      <McpMigrateDialog
        open={migrateGroup !== null}
        onOpenChange={(open) => { if (!open) setMigrateGroup(null); }}
        group={migrateGroup}
        data={data}
        onDone={() => void load()}
      />
      <McpDetailsDialog copy={detailCopy} onOpenChange={(open) => { if (!open) setDetailCopy(null); }} />
      <McpDescriptionDialog
        group={descGroup}
        onOpenChange={(open) => { if (!open) setDescGroup(null); }}
        onSaved={() => void load()}
      />
      <ConfirmDialog
        open={deleteCopy !== null}
        onOpenChange={(open) => { if (!open) setDeleteCopy(null); }}
        title={t("删除确认")}
        description={
          deleteCopy
            ? fmt(
                "确定删除 {0} 端的 MCP「{1}」？会移入回收站，30 天内可恢复。",
                TOOL_LABELS[deleteCopy.tool] ?? deleteCopy.tool,
                deleteCopy.name,
              )
            : ""
        }
        destructive
        busy={deleting}
        confirmText={t("删除")}
        onConfirm={() => void removeCopy()}
      />
    </div>
  );
}
