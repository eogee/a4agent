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
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { useDirPicker } from "@/lib/dir-picker";
import type { ProjectSourcesData } from "./types";

function normalizeRoot(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").toLowerCase();
}

export function SkillSourcesDialog({
  open,
  onOpenChange,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const [data, setData] = useState<ProjectSourcesData | null>(null);
  const [roots, setRoots] = useState<string[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [probe, setProbe] = useState<Record<string, boolean | null>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const probeRoots = (list: string[]) => {
    list.forEach((root) => {
      setProbe((current) => ({ ...current, [root]: null }));
      apiGet<unknown>(`/fs/dirs?path=${encodeURIComponent(root)}`)
        .then(() => setProbe((current) => ({ ...current, [root]: true })))
        .catch(() => setProbe((current) => ({ ...current, [root]: false })));
    });
  };

  const applyData = (next: ProjectSourcesData) => {
    setData(next);
    setRoots(next.roots);
    setIgnored(next.ignored);
    probeRoots(next.roots);
  };

  const load = async () => {
    setLoading(true);
    try {
      applyData(await apiGet<ProjectSourcesData>("/skills/project-sources"));
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
  }, [open]);

  const addRoot = async () => {
    const picked = await pick({ title: t("选择项目文件夹") });
    if (!picked) return;
    const exists = roots.some((root) => normalizeRoot(root) === normalizeRoot(picked));
    if (exists) {
      toast(t("该文件夹已在扫描范围内"));
      return;
    }
    const next = [...roots, picked];
    setRoots(next);
    probeRoots([picked]);
  };

  const saveRoots = async () => {
    if (!roots.length) {
      toast(t("扫描范围不能为空"));
      return;
    }
    setSaving(true);
    try {
      await apiSend("/skills/project-roots", "PUT", { roots });
      toast(t("保存成功"));
      onChanged();
      await load();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setSaving(false);
    }
  };

  const toggleIgnored = async (path: string, ignore: boolean) => {
    const next = ignore ? [...ignored, path] : ignored.filter((item) => item !== path);
    try {
      const result = await apiSend<{ ignored: string[] }>("/skills/project-sources/ignored", "PUT", {
        paths: next,
      });
      setIgnored(result.ignored);
      toast(t("已更新忽略名单"));
      onChanged();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const refresh = async () => {
    setLoading(true);
    try {
      applyData(await apiSend<ProjectSourcesData>("/skills/project-sources/refresh", "POST", {}));
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setLoading(false);
    }
  };

  const hasSkills = data?.projects.filter((project) => project.has_skills).length ?? 0;
  const ignoredSet = new Set(ignored);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[680px]">
        <DialogHeader>
          <DialogTitle>{t("项目来源")}</DialogTitle>
        </DialogHeader>
        <OverlayScrollbar className="max-h-[62vh]" scrollClassName="pr-1">
          <div className="space-y-4">
            <section className="rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">{t("自动发现")}</span>
                <span className="text-xs text-muted-foreground">
                  {fmt("候选 {0} 个 · 含技能 {1} 个 · 已忽略 {2} 个", data?.hints.candidate_count ?? 0, hasSkills, ignored.length)}
                </span>
                <span className="flex-1" />
                <Button type="button" size="xs" variant="outline" disabled={loading} onClick={() => void refresh()}>
                  {t("重新扫描")}
                </Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(data?.hints.sources ?? []).map((source) => (
                  <span key={source.name} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {source.name} · {source.count}
                  </span>
                ))}
              </div>
              {data?.hints.scanned_at && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {fmt("扫描时间：{0}", data.hints.scanned_at)}
                </p>
              )}
            </section>

            <section className="rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">{t("扫描范围")}</span>
                <span className="flex-1" />
                <Button type="button" size="xs" variant="outline" onClick={() => void addRoot()}>
                  {t("添加文件夹")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setRoots(data?.defaults ?? []);
                    probeRoots(data?.defaults ?? []);
                  }}
                >
                  {t("恢复默认")}
                </Button>
              </div>
              <div className="mt-2 space-y-1">
                {roots.map((root) => (
                  <div key={root} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50">
                    <span className="min-w-0 flex-1 truncate" title={root}>
                      {root}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {probe[root] === null ? t("检测中…") : probe[root] ? t("可访问") : t("不存在或无权限")}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setRoots((current) => current.filter((item) => item !== root))}
                    >
                      {t("删除")}
                    </Button>
                  </div>
                ))}
              </div>
              <div className="mt-2 flex justify-end">
                <Button type="button" size="sm" disabled={saving} onClick={() => void saveRoots()}>
                  {t("保存扫描范围")}
                </Button>
              </div>
            </section>

            <section className="rounded-md border border-border p-3">
              <div className="text-sm font-semibold">{t("忽略的项目")}</div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("忽略后不出现在项目视图；恢复后立即生效。")}
              </p>
              <div className="mt-2 space-y-1">
                {data?.projects.map((project) => {
                  const ignoredNow = ignoredSet.has(project.root);
                  if (!project.has_skills && !ignoredNow) return null;
                  return (
                    <div key={project.root} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50">
                      <span className="min-w-0 flex-1 truncate" title={project.root}>
                        {project.project}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {ignoredNow ? t("已忽略") : t("已发现")}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void toggleIgnored(project.root, !ignoredNow)}
                      >
                        {ignoredNow ? t("恢复") : t("忽略")}
                      </Button>
                    </div>
                  );
                })}
                {ignored
                  .filter((path) => !(data?.projects ?? []).some((project) => project.root === path))
                  .map((path) => (
                    <div key={path} className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50">
                      <span className="min-w-0 flex-1 truncate" title={path}>
                        {path}
                      </span>
                      <Button type="button" size="xs" variant="outline" onClick={() => void toggleIgnored(path, false)}>
                        {t("恢复")}
                      </Button>
                    </div>
                  ))}
              </div>
            </section>
          </div>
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
