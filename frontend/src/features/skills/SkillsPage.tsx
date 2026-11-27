import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { MarkdownBody } from "@/components/MarkdownBody";
import { OverlayScrollbar } from "@/components/OverlayScrollbar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import {
  BusyOverlay,
  CardShell,
  SKILL_TOOLS,
  TOOL_LABELS,
  SegControl,
  SearchBox,
  ToolBadge,
  matchTokens,
  useDebouncedValue,
  useMigrationRunner,
} from "@/features/inventory/shared";
import { SkillLogsDialog } from "./SkillLogsDialog";
import { SkillMigrateDialog } from "./SkillMigrateDialog";
import { SkillSourcesDialog } from "./SkillSourcesDialog";
import { SkillTrashDialog } from "./SkillTrashDialog";
import type {
  MigrateResult,
  SkillContent,
  SkillCopy,
  SkillDiscover,
  SkillGroup,
  SkillProject,
} from "./types";

function SkillPreviewDialog({
  open,
  onOpenChange,
  path,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  path: string;
}) {
  const { t, fmt } = useI18n();
  const [content, setContent] = useState<SkillContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !path) return;
    setLoading(true);
    setError("");
    setContent(null);
    apiGet<SkillContent>(`/skills/content?path=${encodeURIComponent(path)}`)
      .then(setContent)
      .catch((err) => setError(errorMessage(err, fmt)))
      .finally(() => setLoading(false));
  }, [open, path]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle>{t("技能预览")}</DialogTitle>
        </DialogHeader>
        <OverlayScrollbar className="max-h-[60vh] rounded-md border border-border bg-card" scrollClassName="p-4">
          {loading ? (
            <p className="text-sm text-muted-foreground">{t("加载中…")}</p>
          ) : error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : content ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold">{content.name}</p>
              <p className="text-xs text-muted-foreground break-all">{content.path}</p>
              {content.description && <p className="text-sm text-muted-foreground">{content.description}</p>}
              <MarkdownBody text={content.body} />
            </div>
          ) : null}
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

export function SkillsPage() {
  const { t, fmt } = useI18n();
  const [data, setData] = useState<SkillDiscover | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [view, setView] = useState<"global" | "project">("global");
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query);

  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);
  const [migrateGroup, setMigrateGroup] = useState<SkillGroup | null>(null);
  const [previewPath, setPreviewPath] = useState("");
  const [deleteCopy, setDeleteCopy] = useState<{ copy: SkillCopy; groupName: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [adaptPlan, setAdaptPlan] = useState<{
    project: SkillProject;
    plan: Array<{ group: SkillGroup; source: Record<string, unknown>; missing: string[] }>;
    shadowed: number;
  } | null>(null);
  const { busy, run } = useMigrationRunner();

  const load = useCallback(async () => {
    setError("");
    try {
      setData(await apiGet<SkillDiscover>("/skills/discover"));
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setLoading(false);
    }
  }, [fmt]);

  useEffect(() => {
    void load();
  }, []);

  const q = debounced.trim();
  const globalMatches = useMemo(
    () =>
      (data?.global ?? []).filter((group) =>
        matchTokens([group.name, group.display_name, group.description], q),
      ),
    [data, q],
  );
  const projectMatches = useMemo(
    () =>
      (data?.projects ?? [])
        .map((project) => ({
          ...project,
          skills: project.skills.filter((group) =>
            matchTokens(
              [group.name, group.display_name, group.description, project.project, project.root],
              q,
            ),
          ),
        }))
        .filter((project) => project.skills.length > 0),
    [data, q],
  );
  const projectMatchCount = projectMatches.reduce((sum, project) => sum + project.skills.length, 0);

  const openCopy = async (copy: SkillCopy) => {
    try {
      await apiSend("/skills/open", "POST", { path: copy.path });
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const removeCopy = async () => {
    if (!deleteCopy) return;
    setDeleting(true);
    try {
      const result = await apiSend<{ message?: string }>("/skills/delete", "POST", {
        path: deleteCopy.copy.path,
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

  const startAdapt = (project: SkillProject) => {
    let shadowed = 0;
    const plan: Array<{ group: SkillGroup; source: Record<string, unknown>; missing: string[] }> = [];
    project.skills.forEach((group) => {
      const missing = SKILL_TOOLS.filter((tool) => {
        if (group.ends.includes(tool)) return false;
        if (tool === "opencode" && group.opencode_visible) return false;
        return true;
      });
      if (!missing.length || !group.copies.length) {
        if (group.opencode_visible && !group.ends.includes("opencode")) shadowed++;
        return;
      }
      const first = group.copies[0];
      plan.push({
        group,
        source: { scope: first.scope, tool: first.tool, project: first.project, name: group.name },
        missing,
      });
    });
    if (!plan.length) {
      const labels = SKILL_TOOLS.map((tool) => TOOL_LABELS[tool] ?? tool).join(" / ");
      let tip = fmt("该项目的 skill 已在 {0} 齐全", labels);
      if (shadowed) tip += fmt("（其中 {0} 个 OpenCode 已可见，无需重复适配）", shadowed);
      toast(tip, { duration: shadowed ? 4200 : 2000 });
      return;
    }
    setAdaptPlan({ project, plan, shadowed });
  };

  const executeAdapt = () => {
    if (!adaptPlan) return;
    const tasks = adaptPlan.plan.map((item) => ({
      label: `「${item.group.name}」→ ${item.missing.map((tool) => TOOL_LABELS[tool] ?? tool).join("、")}`,
      run: () =>
        apiSend<MigrateResult>("/skills/migrate", "POST", {
          sources: [item.source],
          targets: item.missing.map((tool) => ({
            scope: "project",
            tool,
            project: adaptPlan.project.project,
          })),
        }),
    }));
    setAdaptPlan(null);
    void run(fmt("一键适配全部端 · {0}（源端保留）", adaptPlan.project.project), tasks, (aggregate) => {
      toast(
        aggregate.failed
          ? fmt(
              "适配完成：已迁移 {0} 处，失败 {1} 处",
              aggregate.migrated,
              aggregate.failed,
            )
          : fmt("适配完成：已迁移 {0} 处", aggregate.migrated),
        { duration: 3200 },
      );
      void load();
    });
  };

  const renderCard = (group: SkillGroup, scope: "global" | "project", project: string) => {
    const title = group.display_name || group.name;
    return (
      <CardShell key={`${scope}-${project}-${group.name}`}>
        <div className="flex flex-wrap items-center gap-1">
          {group.ends.map((tool) => (
            <ToolBadge key={tool} tool={tool} />
          ))}
          {group.end_count > 1 && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {fmt("{0} 端存在", group.end_count)}
            </span>
          )}
        </div>
        <h3 className="mt-2 truncate text-base font-semibold" title={title}>{title}</h3>
        <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground" title={group.description || undefined}>
          {group.description || t("无描述")}
        </p>
        {group.opencode_visible && !group.ends.includes("opencode") && (
          <p className="mt-1 text-xs text-muted-foreground">
            {fmt("OpenCode 已可见（经 {0}），无需重复迁移", group.opencode_via || t("兼容目录"))}
          </p>
        )}
        <div className="mt-2 space-y-1">
          {group.copies.map((copy) => (
            <div key={`${copy.tool}-${copy.path}`} className="flex items-center gap-1.5 text-xs">
              <ToolBadge tool={copy.tool} />
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={copy.path}>
                {copy.path}
              </span>
              <button
                type="button"
                className="shrink-0 text-success-strong hover:underline"
                onClick={() => void openCopy(copy)}
              >
                {t("打开")}
              </button>
              <button
                type="button"
                className="shrink-0 text-destructive hover:underline"
                onClick={() => setDeleteCopy({ copy, groupName: group.name })}
              >
                {t("删除")}
              </button>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setMigrateGroup(group)}>
            {t("迁移…")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!group.copies.length}
            onClick={() => setPreviewPath(group.copies[0]?.path ?? "")}
          >
            {t("预览")}
          </Button>
        </div>
      </CardShell>
    );
  };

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
          title={t("按技能名称、描述、项目文件夹名或根路径搜索")}
        />
        <span className="flex-1" />
        <button type="button" className="text-xs text-success-strong hover:underline" onClick={() => setSourcesOpen(true)}>
          {t("项目来源")}
        </button>
        <button type="button" className="text-xs text-success-strong hover:underline" onClick={() => setLogsOpen(true)}>
          {t("迁移日志")}
        </button>
        <Button type="button" size="xs" variant="outline" onClick={() => setTrashOpen(true)}>
          {t("回收站")}
        </Button>
        <Button type="button" size="xs" variant="outline" disabled={loading} onClick={() => void load()}>
          {t("刷新")}
        </Button>
      </section>

      {loading ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-muted-foreground">
          {t("加载中…")}
        </div>
      ) : error ? (
        <div className="rounded-lg border border-dashed border-border bg-card py-12 text-center text-sm text-destructive">
          {error}
        </div>
      ) : view === "global" ? (
        globalMatches.length ? (
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {globalMatches.map((group) => renderCard(group, "global", ""))}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
            {q ? (
              <>
                <p>{fmt("没有匹配「{0}」的技能", q)}</p>
                {projectMatchCount > 0 && (
                  <button type="button" className="mt-2 text-success-strong hover:underline" onClick={() => setView("project")}>
                    {fmt("项目视图中有 {0} 个匹配，切换到项目视图", projectMatchCount)}
                  </button>
                )}
              </>
            ) : (
              <>
                <p>{t("各端的全局目录还没有任何 skill")}</p>
                <p className="mt-2 text-xs break-all">
                  {Object.values(data?.roots ?? {}).join(" · ")}
                </p>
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
                <Button type="button" size="xs" variant="outline" onClick={() => startAdapt(project)}>
                  {t("一键适配全部端")}
                </Button>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                {project.skills.map((group) => renderCard(group, "project", project.project))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
          {q ? (
            <>
              <p>{fmt("没有匹配「{0}」的技能", q)}</p>
              {globalMatches.length > 0 && (
                <button type="button" className="mt-2 text-success-strong hover:underline" onClick={() => setView("global")}>
                  {fmt("全局视图中有 {0} 个匹配，切换到全局视图", globalMatches.length)}
                </button>
              )}
            </>
          ) : (
            <p>{t("还没有发现任何项目技能，可在「项目来源」中添加扫描范围")}</p>
          )}
        </div>
      )}

      <SkillSourcesDialog open={sourcesOpen} onOpenChange={setSourcesOpen} onChanged={() => void load()} />
      <SkillLogsDialog open={logsOpen} onOpenChange={setLogsOpen} />
      <SkillTrashDialog open={trashOpen} onOpenChange={setTrashOpen} onChanged={() => void load()} />
      <SkillMigrateDialog
        open={migrateGroup !== null}
        onOpenChange={(open) => { if (!open) setMigrateGroup(null); }}
        group={migrateGroup}
        projects={data?.projects ?? []}
        onDone={() => void load()}
      />
      <SkillPreviewDialog
        open={!!previewPath}
        onOpenChange={(open) => { if (!open) setPreviewPath(""); }}
        path={previewPath}
      />

      <ConfirmDialog
        open={deleteCopy !== null}
        onOpenChange={(open) => { if (!open) setDeleteCopy(null); }}
        title={t("删除确认")}
        description={
          deleteCopy
            ? fmt(
                "确定将「{0}」的 {1} 副本移入回收站？30 天内可恢复。",
                deleteCopy.groupName,
                TOOL_LABELS[deleteCopy.copy.tool] ?? deleteCopy.copy.tool,
              )
            : ""
        }
        destructive
        busy={deleting}
        confirmText={t("删除")}
        onConfirm={() => void removeCopy()}
      />

      <Dialog open={adaptPlan !== null} onOpenChange={(open) => { if (!open) setAdaptPlan(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>
              {adaptPlan ? fmt("一键适配全部端 · {0}", adaptPlan.project.project) : ""}
            </DialogTitle>
          </DialogHeader>
          <div className="text-sm">
            <p className="text-muted-foreground">{t("将按以下计划复制补齐（源端保留）：")}</p>
            <ul className="mt-2 max-h-56 list-disc space-y-1 overflow-auto pl-5">
              {(adaptPlan?.plan ?? []).map((item) => (
                <li key={item.group.name}>
                  「{item.group.name}」→ {item.missing.map((tool) => TOOL_LABELS[tool] ?? tool).join("、")}
                </li>
              ))}
            </ul>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAdaptPlan(null)}>
              {t("取消")}
            </Button>
            <Button type="button" onClick={executeAdapt}>
              {t("执行迁移")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BusyOverlay state={busy} />
    </div>
  );
}
