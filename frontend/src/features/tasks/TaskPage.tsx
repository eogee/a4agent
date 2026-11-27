import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { useDirPicker } from "@/lib/dir-picker";
import { ToolBadge } from "@/features/inventory/shared";
import { cn } from "@/lib/utils";
import { SkillPickerDialog } from "./SkillPickerDialog";
import { LoopHistoryDialog, TaskDetailDialog, TaskStatusBadge } from "./TaskDialogs";
import { useTasks } from "./TaskProvider";
import {
  STATUS_KEYS,
  WEEKDAYS_EN,
  WEEKDAYS_ZH,
  countdownSeconds,
  formatCountdown,
  formatDuration,
  scheduleConfig,
  scheduleLine,
  timeoutOptions,
} from "./logic";
import type {
  EnginesPayload,
  LoopItem,
  LoopsPayload,
  SkillRef,
  TaskItem,
} from "./types";

function defaultOnceAt(): string {
  const date = new Date(Date.now() + 3600_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function TaskPage() {
  const { t, fmt, lang } = useI18n();
  const { pick } = useDirPicker();
  const {
    tasks,
    loading: tasksLoading,
    error: tasksError,
    ensureStarted,
    refresh: refreshTasks,
  } = useTasks();

  const [engines, setEngines] = useState<EnginesPayload | null>(null);
  const [enginesLoading, setEnginesLoading] = useState(true);
  const [enginesError, setEnginesError] = useState("");
  const [loops, setLoops] = useState<LoopsPayload | null>(null);
  const [loopsError, setLoopsError] = useState("");
  const [now, setNow] = useState(Date.now());

  const [prompt, setPrompt] = useState("");
  const [tool, setTool] = useState("");
  const [skills, setSkills] = useState<SkillRef[]>([]);
  const [workdir, setWorkdir] = useState("");
  const [timeoutSeconds, setTimeoutSeconds] = useState(600);
  const [planMode, setPlanMode] = useState<"now" | "scheduled">("now");
  const [planName, setPlanName] = useState("");
  const [scheduleType, setScheduleType] = useState("interval");
  const [intervalMinutes, setIntervalMinutes] = useState(30);
  const [dailyTime, setDailyTime] = useState("09:00");
  const [weeklyDays, setWeeklyDays] = useState<number[]>([1]);
  const [weeklyTime, setWeeklyTime] = useState("09:00");
  const [onceAt, setOnceAt] = useState(defaultOnceAt);
  const [modelLock, setModelLock] = useState("");
  const [editingLoop, setEditingLoop] = useState<LoopItem | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [detailTaskId, setDetailTaskId] = useState<number | null>(null);
  const [historyLoop, setHistoryLoop] = useState<LoopItem | null>(null);
  const [cancelTarget, setCancelTarget] = useState<TaskItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TaskItem | null>(null);
  const [loopDeleteTarget, setLoopDeleteTarget] = useState<LoopItem | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorDialog, setErrorDialog] = useState<{ title: string; message: string } | null>(null);
  const formRef = useRef<HTMLElement>(null);

  const loadEngines = useCallback(
    async (refresh = false) => {
      setEnginesLoading(true);
      setEnginesError("");
      try {
        const data = await apiGet<EnginesPayload>(
          `/tasks/engines${refresh ? "?refresh=true" : ""}`,
        );
        setEngines(data);
        setTool((current) => current || data.engines.find((engine) => engine.installed)?.tool || "");
      } catch (error) {
        setEnginesError(errorMessage(error, fmt));
      } finally {
        setEnginesLoading(false);
      }
    },
    [fmt],
  );

  const loadLoops = useCallback(async () => {
    setLoopsError("");
    try {
      setLoops(await apiGet<LoopsPayload>("/loops"));
    } catch (error) {
      setLoopsError(errorMessage(error, fmt));
    }
  }, [fmt]);

  useEffect(() => {
    ensureStarted();
    void loadEngines();
    void loadLoops();
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => void loadLoops(), 15000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [ensureStarted, loadEngines, loadLoops]);

  const currentEngine = (engines?.engines ?? []).find((engine) => engine.tool === tool);
  const scheduled = planMode === "scheduled" || editingLoop !== null;
  const modelText =
    scheduled && tool === "dsh" && modelLock
      ? modelLock
      : currentEngine?.current_model ||
        (editingLoop?.tool === tool ? editingLoop.model : "") ||
        "";

  const resetForm = (mode: "now" | "scheduled") => {
    setPrompt("");
    setSkills([]);
    setWorkdir("");
    setTimeoutSeconds(600);
    setPlanMode(mode);
    setPlanName("");
    setScheduleType("interval");
    setIntervalMinutes(30);
    setDailyTime("09:00");
    setWeeklyDays([1]);
    setWeeklyTime("09:00");
    setOnceAt(defaultOnceAt());
    setModelLock("");
    setEditingLoop(null);
  };

  const changePlanMode = (mode: "now" | "scheduled") => {
    if (editingLoop) return;
    setPlanMode(mode);
    const options = timeoutOptions(mode === "scheduled");
    if (!options.includes(timeoutSeconds)) setTimeoutSeconds(600);
    if (mode === "now") setPlanName("");
  };

  const changeTool = (next: string) => {
    setTool(next);
    if (next !== "dsh") setModelLock("");
  };

  const chooseWorkdir = async () => {
    const picked = await pick({ title: t("选择工作目录") });
    if (picked) setWorkdir(picked);
  };

  const startEdit = (loop: LoopItem) => {
    setEditingLoop(loop);
    setPrompt(loop.task_content);
    setTool(loop.tool);
    setWorkdir(loop.workdir);
    setTimeoutSeconds(loop.timeout_seconds);
    setPlanMode("scheduled");
    setPlanName(loop.name);
    setScheduleType(loop.schedule_type);
    const config = loop.schedule_config || {};
    if (loop.schedule_type === "interval") setIntervalMinutes(Number(config.minutes || 30));
    if (loop.schedule_type === "daily") setDailyTime(String(config.time || "09:00"));
    if (loop.schedule_type === "weekly") {
      setWeeklyDays((config.weekdays as number[]) || [1]);
      setWeeklyTime(String(config.time || "09:00"));
    }
    if (loop.schedule_type === "once") {
      setOnceAt(String(config.run_at || "").replace(" ", "T"));
    }
    setSkills(loop.skills);
    setModelLock(loop.model || "");
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const cancelEdit = () => {
    setEditingLoop(null);
    setPlanMode("now");
    setPlanName("");
    setWorkdir("");
    setSkills([]);
    setModelLock("");
  };

  const startNewLoop = () => {
    resetForm("scheduled");
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const showError = (error: unknown, fallbackTitle: string) => {
    const message = errorMessage(error, fmt);
    setErrorDialog({
      title: message.includes("预检未通过") ? t("预检未通过") : fallbackTitle,
      message,
    });
  };

  const submit = async () => {
    if (!prompt.trim()) {
      toast(t("请填写任务描述"));
      return;
    }
    if (!tool) {
      toast(t("请选择引擎"));
      return;
    }
    if (editingLoop || planMode === "scheduled") {
      if (scheduleType === "once" && !onceAt) {
        toast(t("请选择执行时间"));
        return;
      }
      if (scheduleType === "interval" && intervalMinutes < 1) {
        toast(t("间隔至少 1 分钟"));
        return;
      }
      if (scheduleType === "daily" && !dailyTime) {
        toast(t("请选择执行时刻"));
        return;
      }
      if (scheduleType === "weekly" && !weeklyDays.length) {
        toast(t("每周计划至少要选一天"));
        return;
      }
    }
    setSubmitting(true);
    try {
      if (!editingLoop && planMode === "now") {
        const task = await apiSend<TaskItem>("/tasks", "POST", {
          prompt: prompt.trim(),
          tool,
          working_dir: workdir || null,
          timeout_seconds: timeoutSeconds,
          skills,
        });
        toast(fmt("任务 #{0} 已入队", task.id));
        setPrompt("");
        await refreshTasks();
      } else {
        const name = planName.trim() || prompt.trim().slice(0, 20);
        const body = {
          name,
          tool,
          task_content: prompt.trim(),
          workdir,
          schedule_type: scheduleType,
          schedule_config: scheduleConfig(scheduleType, {
            intervalMinutes,
            dailyTime,
            weeklyDays,
            weeklyTime,
            onceAt,
          }),
          timeout_seconds: timeoutSeconds,
          catch_up: editingLoop?.catch_up ?? false,
          enabled: editingLoop?.enabled ?? true,
          model: tool === "dsh" ? modelLock : "",
          skills,
        };
        if (editingLoop) {
          await apiSend(`/loops/${editingLoop.id}`, "PUT", body);
          toast(t("计划已保存"));
        } else {
          await apiSend("/loops", "POST", body);
          toast(t("循环任务已创建，到点自动执行"));
        }
        setPrompt("");
        setPlanName("");
        setEditingLoop(null);
        setPlanMode("scheduled");
        await loadLoops();
      }
    } catch (error) {
      showError(error, editingLoop ? t("保存失败") : t("下发失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const cancelTask = async () => {
    if (!cancelTarget) return;
    setActionBusy(true);
    try {
      const result = await apiSend<{ cancelled: boolean }>(`/tasks/${cancelTarget.id}/cancel`, "POST", {});
      toast(result.cancelled ? t("已请求取消任务") : t("任务已结束，无法取消"));
      setCancelTarget(null);
      await refreshTasks();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setActionBusy(false);
    }
  };

  const deleteTask = async () => {
    if (!deleteTarget) return;
    setActionBusy(true);
    try {
      await apiSend(`/tasks/${deleteTarget.id}`, "DELETE", {});
      toast(t("已删除"));
      setDeleteTarget(null);
      await refreshTasks();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setActionBusy(false);
    }
  };

  const toggleLoop = async (loop: LoopItem, enabled: boolean) => {
    try {
      await apiSend(`/loops/${loop.id}/${enabled ? "enable" : "disable"}`, "POST", {});
      await loadLoops();
    } catch (error) {
      toast(errorMessage(error, fmt));
      await loadLoops();
    }
  };

  const runLoopNow = async (loop: LoopItem) => {
    try {
      const task = await apiSend<TaskItem>(`/loops/${loop.id}/run`, "POST", {});
      toast(fmt("已开始执行：任务 #{0}", task.id));
      await Promise.all([loadLoops(), refreshTasks()]);
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const deleteLoop = async () => {
    if (!loopDeleteTarget) return;
    setActionBusy(true);
    try {
      const result = await apiSend<{ runs_deleted: number }>(`/loops/${loopDeleteTarget.id}`, "DELETE", {});
      toast(fmt("已删除，含 {0} 条运行记录", result.runs_deleted));
      setLoopDeleteTarget(null);
      await Promise.all([loadLoops(), refreshTasks()]);
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setActionBusy(false);
    }
  };

  const toggleWeekday = (day: number) => {
    setWeeklyDays((current) =>
      current.includes(day) ? current.filter((value) => value !== day) : [...current, day],
    );
  };

  const timeoutChoices = timeoutOptions(planMode === "scheduled");

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t("计划中的任务")}</h2>
          <span className="text-xs text-muted-foreground">
            {loops?.scheduler.running
              ? fmt("调度中 · 每 {0} 秒扫描", loops.scheduler.scan_interval)
              : t("调度已停止")}
          </span>
          <span className="flex-1" />
          <Button type="button" size="xs" variant="outline" onClick={() => void loadLoops()}>
            {t("刷新")}
          </Button>
          <Button type="button" size="xs" onClick={startNewLoop}>
            {t("新建循环任务")}
          </Button>
        </div>
        {loopsError ? (
          <p className="mt-3 text-sm text-destructive">{loopsError}</p>
        ) : !(loops?.loops ?? []).length ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {t("还没有计划。在上方表单把执行计划切到「按计划循环」并保存，到点会自动执行。")}
          </p>
        ) : (
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            {(loops?.loops ?? []).map((loop) => {
              const seconds = countdownSeconds(loop.next_run_at, now);
              return (
                <article key={loop.id} className="rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ToolBadge tool={loop.tool} />
                    <span className="font-medium">{loop.name}</span>
                    {loop.running && (
                      <span className="rounded bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning">
                        {t("执行中")}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">#{loop.id}</span>
                    <span className="flex-1" />
                    <Switch
                      size="sm"
                      checked={loop.enabled}
                      disabled={loop.status === "completed"}
                      aria-label={t("启用")}
                      onCheckedChange={(checked) => void toggleLoop(loop, checked)}
                    />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{scheduleLine(loop, lang)}</p>
                  <p className="text-xs text-muted-foreground">
                    {loop.next_run_at
                      ? `${fmt("下次运行 {0}", loop.next_run_at)}（${formatCountdown(seconds, lang)}）`
                      : t("无下次运行")}
                  </p>
                  <p className="mt-1 line-clamp-2 text-sm" title={loop.task_content}>
                    {loop.task_content}
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {[
                      loop.workdir || t("未选择工作目录"),
                      loop.model || "",
                      fmt("超时 {0} 分钟", Math.round(loop.timeout_seconds / 60)),
                      loop.catch_up ? t("启动时补跑") : "",
                      loop.last_run
                        ? fmt(
                            "最近 {0} · {1}",
                            t(STATUS_KEYS[loop.last_run.status]),
                            loop.last_run.finished_at || loop.last_run.created_at,
                          )
                        : t("还没有运行记录"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {loop.last_run?.error_summary && (
                    <p className="mt-1 line-clamp-2 text-xs text-destructive" title={loop.last_run.error_summary}>
                      {loop.last_run.error_summary}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={loop.status === "completed"}
                      onClick={() => void runLoopNow(loop)}
                    >
                      {t("立即执行")}
                    </Button>
                    <Button type="button" size="xs" variant="outline" onClick={() => setHistoryLoop(loop)}>
                      {t("运行历史")}
                    </Button>
                    <Button type="button" size="xs" variant="outline" onClick={() => startEdit(loop)}>
                      {t("编辑")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="destructive-outline"
                      onClick={() => setLoopDeleteTarget(loop)}
                    >
                      {t("删除")}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section ref={formRef} className="rounded-lg border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">
            {editingLoop
              ? fmt("正在编辑计划 #{0} · {1}", editingLoop.id, editingLoop.name)
              : t("下发任务")}
          </h2>
          {editingLoop && (
            <Button type="button" size="xs" variant="outline" onClick={cancelEdit}>
              {t("取消编辑")}
            </Button>
          )}
        </div>

        <div className="mt-3 space-y-3">
          <Textarea
            rows={4}
            value={prompt}
            placeholder={t("描述任务内容：目标、约束、期望产出。引擎会在后台执行并留下完整日志。")}
            onChange={(event) => setPrompt(event.target.value)}
          />

          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{t("引擎")}</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={enginesLoading}
                onClick={() => void loadEngines(true)}
              >
                {t("重新检测")}
              </Button>
              {engines?.active_config && (
                <span className="text-xs text-muted-foreground">
                  {fmt("当前生效：{0}（{1}）", engines.active_config.name, engines.active_config.model)}
                </span>
              )}
            </div>
            {enginesError ? (
              <p className="text-sm text-destructive">{enginesError}</p>
            ) : (
              <div className="flex flex-wrap gap-3">
                {(engines?.engines ?? []).map((engine) => (
                  <label
                    key={engine.tool}
                    className={cn(
                      "inline-flex items-center gap-1.5 text-sm",
                      !engine.installed && "text-muted-foreground",
                    )}
                    title={engine.error || engine.command || ""}
                  >
                    <input
                      type="radio"
                      name="task-engine"
                      className="size-4 accent-success"
                      disabled={!engine.installed}
                      checked={tool === engine.tool}
                      onChange={() => changeTool(engine.tool)}
                    />
                    {engine.label}
                    {engine.version ? (
                      <span className="text-xs text-muted-foreground">{engine.version}</span>
                    ) : null}
                    {!engine.installed && (
                      <span className="text-[11px]">
                        {engine.http ? t("服务未运行") : t("未安装")}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setPickerOpen(true)}>
              {t("选择技能…")}
            </Button>
            {skills.map((skill) => (
              <span key={skill.name} className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1 text-xs">
                {skill.name}
                <button
                  type="button"
                  className="text-destructive"
                  aria-label={fmt("移除 {0}", skill.name)}
                  onClick={() => setSkills((current) => current.filter((item) => item.name !== skill.name))}
                >
                  ×
                </button>
              </span>
            ))}
            {skills.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {fmt("已选 {0} 个 · 任务结束自动移除", skills.length)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{t("工作目录")}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void chooseWorkdir()}>
              {t("选择文件夹…")}
            </Button>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={workdir}>
              {workdir || t("未选择 · 引擎在用户主目录执行")}
            </span>
            {workdir && (
              <button type="button" className="text-xs text-destructive" onClick={() => setWorkdir("")}>
                {t("清除")}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium">{t("使用模型")}</span>
            <span className="text-sm text-muted-foreground">{modelText || t("以实测为准")}</span>
            {scheduled && tool === "dsh" && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">{t("锁定模型")}</span>
                <Input
                  value={modelLock}
                  placeholder="provider/model"
                  className="h-8 w-52"
                  onChange={(event) => setModelLock(event.target.value)}
                />
                {modelLock && (
                  <button type="button" className="text-xs text-destructive" onClick={() => setModelLock("")}>
                    {t("清除")}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium">{t("超时")}</span>
              <select
                value={timeoutSeconds}
                onChange={(event) => setTimeoutSeconds(Number(event.target.value))}
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/35"
              >
                {timeoutChoices.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {fmt("{0} 分钟", Math.round(seconds / 60))}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-sm">
              <span className="font-medium">{t("执行计划")}</span>
              <select
                value={editingLoop ? "scheduled" : planMode}
                disabled={editingLoop !== null}
                onChange={(event) => changePlanMode(event.target.value as "now" | "scheduled")}
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/35 disabled:opacity-60"
              >
                <option value="now">{t("立即执行")}</option>
                <option value="scheduled">{t("按计划循环")}</option>
              </select>
            </label>
          </div>

          {scheduled && (
            <div className="space-y-2 rounded-md border border-border p-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="space-y-1 text-sm">
                  <span className="font-medium">{t("计划名称")}</span>
                  <Input
                    value={planName}
                    placeholder={t("留空取任务描述前 20 字")}
                    onChange={(event) => setPlanName(event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="font-medium">{t("周期")}</span>
                  <select
                    value={scheduleType}
                    onChange={(event) => setScheduleType(event.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/35"
                  >
                    <option value="interval">{t("每 N 分钟")}</option>
                    <option value="daily">{t("每天")}</option>
                    <option value="weekly">{t("每周")}</option>
                    <option value="once">{t("一次性")}</option>
                  </select>
                </label>
              </div>
              {scheduleType === "interval" && (
                <label className="flex items-center gap-2 text-sm">
                  <span>{t("每隔")}</span>
                  <Input
                    type="number"
                    min={1}
                    max={10080}
                    value={intervalMinutes}
                    className="h-8 w-28"
                    onChange={(event) => setIntervalMinutes(Number(event.target.value))}
                  />
                  <span>{t("分钟")}</span>
                </label>
              )}
              {scheduleType === "daily" && (
                <label className="flex items-center gap-2 text-sm">
                  <span>{t("每天")}</span>
                  <Input
                    type="time"
                    value={dailyTime}
                    className="h-8 w-32"
                    onChange={(event) => setDailyTime(event.target.value)}
                  />
                </label>
              )}
              {scheduleType === "weekly" && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-3">
                    {WEEKDAYS_ZH.map((label, index) => (
                      <label key={label} className="inline-flex items-center gap-1 text-sm">
                        <input
                          type="checkbox"
                          className="size-4 accent-success"
                          checked={weeklyDays.includes(index + 1)}
                          onChange={() => toggleWeekday(index + 1)}
                        />
                        {lang === "zh" ? t(label) : WEEKDAYS_EN[index]}
                      </label>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <span>{t("时刻")}</span>
                    <Input
                      type="time"
                      value={weeklyTime}
                      className="h-8 w-32"
                      onChange={(event) => setWeeklyTime(event.target.value)}
                    />
                  </label>
                </div>
              )}
              {scheduleType === "once" && (
                <label className="flex items-center gap-2 text-sm">
                  <span>{t("执行时间")}</span>
                  <Input
                    type="datetime-local"
                    value={onceAt}
                    className="h-8 w-56"
                    onChange={(event) => setOnceAt(event.target.value)}
                  />
                </label>
              )}
            </div>
          )}

          <div className="flex justify-end">
            <Button type="button" onClick={() => void submit()} disabled={submitting}>
              {editingLoop ? t("保存修改") : scheduled ? t("保存计划") : t("下发任务")}
            </Button>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t("任务队列")}</h2>
          <span className="flex-1" />
          <Button type="button" size="xs" variant="outline" onClick={() => void refreshTasks()}>
            {t("刷新")}
          </Button>
        </div>
        {tasksLoading && !tasks.length ? (
          <p className="mt-3 text-sm text-muted-foreground">{t("加载中…")}</p>
        ) : tasksError ? (
          <p className="mt-3 text-sm text-destructive">{tasksError}</p>
        ) : !tasks.length ? (
          <p className="mt-3 text-sm text-muted-foreground">
            {t("还没有任务。填写任务描述并点「下发任务」，引擎会在后台跑完并留下产出。")}
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            {tasks.map((task) => {
              const live = task.status === "pending" || task.status === "running";
              return (
                <article key={task.id} className="rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <TaskStatusBadge status={task.status} />
                    <ToolBadge tool={task.tool} />
                    <span className="text-xs text-muted-foreground">#{task.id}</span>
                    <span className="text-xs text-muted-foreground">{task.created_at}</span>
                    <span className="flex-1" />
                    {live && (
                      <Button type="button" size="xs" variant="destructive-outline" onClick={() => setCancelTarget(task)}>
                        {t("取消")}
                      </Button>
                    )}
                    <Button type="button" size="xs" variant="outline" onClick={() => setDetailTaskId(task.id)}>
                      {t("查看产出")}
                    </Button>
                    {!live && (
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive-outline"
                        onClick={() => setDeleteTarget(task)}
                      >
                        {t("删除")}
                      </Button>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm" title={task.prompt}>{task.prompt}</p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {[
                      task.duration_seconds !== null ? fmt("耗时 {0}", formatDuration(task.duration_seconds, lang)) : "",
                      task.working_dir || "",
                      task.model || "",
                      task.loop_id ? fmt("循环 #{0}", task.loop_id) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {task.status === "precheck_failed" && task.error_summary && (
                    <p className="mt-1 text-xs text-destructive">{task.error_summary}</p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <SkillPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        tool={tool}
        workdir={workdir}
        selected={skills}
        onConfirm={setSkills}
      />
      <TaskDetailDialog
        taskId={detailTaskId}
        onOpenChange={(open) => { if (!open) setDetailTaskId(null); }}
      />
      <LoopHistoryDialog
        loop={historyLoop}
        onOpenChange={(open) => { if (!open) setHistoryLoop(null); }}
        onChanged={() => {
          void loadLoops();
          void refreshTasks();
        }}
      />

      <ConfirmDialog
        open={cancelTarget !== null}
        onOpenChange={(open) => { if (!open) setCancelTarget(null); }}
        title={t("取消任务")}
        description={cancelTarget ? fmt("确定取消任务 #{0}？会终止引擎进程。", cancelTarget.id) : ""}
        destructive
        busy={actionBusy}
        confirmText={t("取消任务")}
        onConfirm={() => void cancelTask()}
      />
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title={t("删除任务")}
        description={deleteTarget ? fmt("删除任务 #{0} 及其产出文件？", deleteTarget.id) : ""}
        destructive
        busy={actionBusy}
        confirmText={t("删除")}
        onConfirm={() => void deleteTask()}
      />
      <ConfirmDialog
        open={loopDeleteTarget !== null}
        onOpenChange={(open) => { if (!open) setLoopDeleteTarget(null); }}
        title={t("删除循环任务")}
        description={
          loopDeleteTarget
            ? fmt("删除循环「{0}」及其全部运行记录？", loopDeleteTarget.name)
            : ""
        }
        destructive
        busy={actionBusy}
        confirmText={t("删除")}
        onConfirm={() => void deleteLoop()}
      />

      <Dialog open={errorDialog !== null} onOpenChange={(open) => { if (!open) setErrorDialog(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{errorDialog?.title ?? ""}</DialogTitle>
          </DialogHeader>
          <p className="text-sm whitespace-pre-wrap text-muted-foreground">{errorDialog?.message ?? ""}</p>
          <DialogFooter>
            <Button type="button" onClick={() => setErrorDialog(null)}>
              {t("关闭")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}
