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
import { useI18n } from "@/i18n";
import { apiSend } from "@/lib/api";
import { useDirPicker } from "@/lib/dir-picker";
import {
  BusyOverlay,
  SKILL_TOOLS,
  TOOL_LABELS,
  ToolBadge,
  scopeLabel,
  useMigrationRunner,
} from "@/features/inventory/shared";
import type { MigrateResult, SkillGroup, SkillProject } from "./types";

const CUSTOM = "__custom__";

export function SkillMigrateDialog({
  open,
  onOpenChange,
  group,
  projects,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: SkillGroup | null;
  projects: SkillProject[];
  onDone: () => void;
}) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const { busy, run } = useMigrationRunner();
  const [sourceIndex, setSourceIndex] = useState(0);
  const [targets, setTargets] = useState<Set<string>>(new Set());
  const [customRoot, setCustomRoot] = useState("");

  useEffect(() => {
    if (!open) return;
    setSourceIndex(0);
    setTargets(new Set());
    setCustomRoot("");
  }, [open, group?.name]);

  if (!group) return null;
  const source = group.copies[sourceIndex] ?? group.copies[0];
  const keyOf = (scope: string, tool: string, project: string) => `${scope}|${tool}|${project}`;
  const isSource = (scope: string, tool: string, project: string) =>
    !!source &&
    scope === source.scope &&
    tool === source.tool &&
    (project || "") === (source.project || "");

  const toggle = (key: string) => {
    setTargets((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderTarget = (scope: "global" | "project", tool: string, project: string) => {
    const key = keyOf(scope, tool, project);
    const disabled = isSource(scope, tool, project);
    const place =
      scope === "global"
        ? t("全局")
        : project === CUSTOM
          ? t("所选文件夹")
          : project;
    return (
      <label
        key={key}
        className={
          disabled
            ? "flex items-center gap-1.5 rounded px-1 py-0.5 text-xs text-muted-foreground opacity-60"
            : "flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-xs hover:bg-muted/60"
        }
        title={place}
      >
        <input
          type="checkbox"
          className="size-3.5 accent-success"
          disabled={disabled}
          checked={targets.has(key)}
          onChange={() => toggle(key)}
        />
        <ToolBadge tool={tool} />
        <span className="truncate">{place}</span>
      </label>
    );
  };

  const start = () => {
    const selected = Array.from(targets);
    if (!selected.length) {
      toast(t("请至少勾选一个迁移目标"));
      return;
    }
    const customKeys = selected.filter((key) => key.split("|")[2] === CUSTOM);
    if (customKeys.length && !customRoot) {
      toast(t("请先选择项目文件夹"));
      return;
    }
    const sourceRef = {
      scope: source.scope,
      tool: source.tool,
      project: source.project,
      name: group.name,
    };
    const targetObjects = selected.map((key) => {
      const [scope, tool, project] = key.split("|");
      if (project === CUSTOM) {
        return { scope: "project", tool, project: null, project_root: customRoot };
      }
      return { scope, tool, project: project || null };
    });
    const tasks = targetObjects.map((target) => {
      const place =
        "project_root" in target
          ? fmt("自选「{0}」", target.project_root ?? "")
          : scopeLabel(target.scope, target.project, t);
      return {
        label: `「${group.name}」→ ${TOOL_LABELS[target.tool] ?? target.tool} · ${place}`,
        run: () =>
          apiSend<MigrateResult>("/skills/migrate", "POST", {
            sources: [sourceRef],
            targets: [target],
          }),
      };
    });
    void run(fmt("迁移「{0}」（源端保留）", group.name), tasks, (aggregate) => {
      toast(
        fmt(
          "已迁移 {0} 处，跳过 {1}，旧版入回收站 {2}，失败 {3}",
          aggregate.migrated,
          aggregate.skipped,
          aggregate.conflicts_trashed,
          aggregate.failed,
        ),
        { duration: 3200 },
      );
      onOpenChange(false);
      onDone();
    });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle>{fmt("迁移「{0}」（复制，保留原件）", group.name)}</DialogTitle>
          </DialogHeader>
          <OverlayScrollbar className="max-h-[58vh]" scrollClassName="pr-1">
            <div className="space-y-4">
              <section>
                <p className="mb-1.5 text-sm font-semibold">{t("迁移哪一份？")}</p>
                <div className="space-y-1">
                  {group.copies.map((copy, index) => (
                    <label key={`${copy.tool}-${copy.path}`} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted/60">
                      <input
                        type="radio"
                        name="skill-source"
                        className="size-3.5 accent-success"
                        checked={sourceIndex === index}
                        onChange={() => {
                          setSourceIndex(index);
                          setTargets(new Set());
                        }}
                      />
                      <ToolBadge tool={copy.tool} />
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={copy.path}>
                        {scopeLabel(copy.scope, copy.project, t)} · {copy.path}
                      </span>
                    </label>
                  ))}
                </div>
              </section>

              <section>
                <p className="text-sm font-semibold">{t("复制到哪些位置？（目标端同名旧版将移入回收站）")}</p>
                <div className="mt-2 space-y-2">
                  <div>
                    <p className="mb-1 text-xs font-medium text-muted-foreground">{t("全局")}</p>
                    <div className="flex flex-wrap gap-1">{SKILL_TOOLS.map((tool) => renderTarget("global", tool, ""))}</div>
                  </div>
                  {projects.map((project) => (
                    <div key={project.project}>
                      <p className="mb-1 truncate text-xs font-medium text-muted-foreground" title={project.root}>
                        {project.project}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {SKILL_TOOLS.map((tool) => renderTarget("project", tool, project.project))}
                      </div>
                    </div>
                  ))}
                  <div>
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <p className="text-xs font-medium text-muted-foreground">{t("自选项目文件夹")}</p>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={async () => {
                          const picked = await pick({ title: t("选择项目文件夹") });
                          if (picked) setCustomRoot(picked);
                        }}
                      >
                        {t("选择文件夹")}
                      </Button>
                      <span className="min-w-0 truncate text-xs text-muted-foreground" title={customRoot}>
                        {customRoot || t("未选择")}
                      </span>
                      <span className="text-[11px] text-muted-foreground">{t("目录缺失自动创建")}</span>
                    </div>
                    <div className={customRoot ? "flex flex-wrap gap-1" : "flex flex-wrap gap-1 opacity-50"}>
                      {SKILL_TOOLS.map((tool) => renderTarget("project", tool, CUSTOM))}
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </OverlayScrollbar>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("取消")}
            </Button>
            <Button type="button" onClick={start}>
              {t("开始迁移")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <BusyOverlay state={busy} />
    </>
  );
}
