import { useEffect, useMemo, useState } from "react";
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
import { useI18n } from "@/i18n";
import { apiGet } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { ToolBadge, matchTokens } from "@/features/inventory/shared";
import { isUnderRoot } from "./logic";
import type { SkillRef } from "./types";
import type { SkillDiscover, SkillGroup, SkillProject } from "@/features/skills/types";

interface Item {
  group: SkillGroup;
  project: SkillProject | null;
  ref: SkillRef;
  compatible: boolean;
}

export function SkillPickerDialog({
  open,
  onOpenChange,
  tool,
  workdir,
  selected,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tool: string;
  workdir: string;
  selected: SkillRef[];
  onConfirm: (skills: SkillRef[]) => void;
}) {
  const { t, fmt } = useI18n();
  const [data, setData] = useState<SkillDiscover | null>(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Map<string, SkillRef>>(new Map());

  useEffect(() => {
    if (!open) return;
    setPicked(new Map(selected.map((item) => [item.name, item])));
    setQuery("");
    setLoading(true);
    const queryPath = workdir ? `?workdir=${encodeURIComponent(workdir)}` : "";
    apiGet<SkillDiscover>(`/skills/discover${queryPath}`)
      .then(setData)
      .catch((error) => toast(errorMessage(error, fmt)))
      .finally(() => setLoading(false));
  }, [open]);

  const buildItem = (group: SkillGroup, project: SkillProject | null): Item | null => {
    const copy = group.copies.find((item) => item.tool === tool) ?? group.copies[0];
    if (!copy) return null;
    const compatible = group.ends.includes(tool) || (tool === "opencode" && group.opencode_visible);
    return {
      group,
      project,
      compatible,
      ref: {
        name: group.name,
        source_tool: copy.tool,
        source_scope: copy.scope,
        source_project: copy.project ?? "",
        source_path: copy.path,
      },
    };
  };

  const groups = useMemo(() => {
    if (!data) return [] as Array<{ label: string; root: string; items: Item[] }>;
    const result: Array<{ label: string; root: string; items: Item[] }> = [];
    if (workdir) {
      const matching = data.projects.filter(
        (project) => project.source === "workdir" || isUnderRoot(workdir, project.root),
      );
      matching.forEach((project) => {
        const items = project.skills
          .map((group) => buildItem(group, project))
          .filter((item): item is Item => item !== null);
        if (items.length) {
          result.push({ label: project.project, root: project.root, items });
        }
      });
    }
    const globalItems = data.global
      .map((group) => buildItem(group, null))
      .filter((item): item is Item => item !== null);
    if (globalItems.length) result.push({ label: t("全局技能"), root: "", items: globalItems });
    return result;
  }, [data, workdir, tool]);

  const filtered = useMemo(() => {
    const keyword = query.trim();
    if (!keyword) return groups;
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) =>
          matchTokens([item.group.name, item.group.display_name, item.group.description], keyword),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, query]);

  const toggle = (item: Item) => {
    setPicked((current) => {
      const next = new Map(current);
      if (next.has(item.group.name)) {
        next.delete(item.group.name);
        return next;
      }
      if (next.size >= 20) {
        toast(t("一次最多选择 20 个技能"));
        return current;
      }
      next.set(item.group.name, item.ref);
      return next;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[700px]">
        <DialogHeader>
          <DialogTitle>{t("选择技能")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          {!workdir && (
            <p className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
              {t("未选工作目录时技能不会注入，仅作提示词建议")}
            </p>
          )}
          <Input
            value={query}
            placeholder={t("搜索技能名称、描述")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <OverlayScrollbar className="h-80 rounded-md border border-border" scrollClassName="p-2">
          {loading ? (
            <p className="p-4 text-sm text-muted-foreground">{t("加载中…")}</p>
          ) : filtered.length ? (
            <div className="space-y-3">
              {filtered.map((section) => (
                <section key={`${section.label}-${section.root}`}>
                  <div className="mb-1 flex items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">{section.label}</span>
                    {section.root && (
                      <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={section.root}>
                        {section.root}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    {section.items.map((item) => {
                      const checked = picked.has(item.group.name);
                      return (
                        <label
                          key={`${item.group.name}-${item.ref.source_path}`}
                          className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm hover:bg-muted/60"
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5 size-4 accent-success"
                            checked={checked}
                            onChange={() => toggle(item)}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-1">
                              <span className="font-medium">{item.group.display_name || item.group.name}</span>
                              {item.group.ends.map((end) => (
                                <ToolBadge key={end} tool={end} />
                              ))}
                              {!item.compatible && (
                                <span className="text-[11px] text-warning" title={t("该端不会加载此技能")}>
                                  {t("不兼容")}
                                </span>
                              )}
                            </span>
                            <span className="mt-0.5 line-clamp-1 block text-xs text-muted-foreground">
                              {item.group.description || t("无描述")}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <p className="p-4 text-sm text-muted-foreground">
              {query ? t("没有匹配的技能") : t("没有可用的技能")}
            </p>
          )}
        </OverlayScrollbar>
        <DialogFooter>
          <span className="mr-auto self-center text-xs text-muted-foreground">
            {fmt("已选 {0} / 20", picked.size)}
          </span>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("取消")}
          </Button>
          <Button
            type="button"
            onClick={() => {
              onConfirm(Array.from(picked.values()));
              onOpenChange(false);
            }}
          >
            {t("确定")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
