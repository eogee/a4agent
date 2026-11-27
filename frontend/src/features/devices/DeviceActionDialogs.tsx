import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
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
import { apiGet, apiPostForm, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { useDirPicker } from "@/lib/dir-picker";
import type {
  DeviceEntry,
  JobResult,
  RemoteTaskDetail,
  RemoteTaskList,
} from "./types";
import { useTofuGuard } from "./useTofuGuard";

function fmtTime(ts: number | null | undefined): string {
  if (!ts) return "—";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return "—";
  }
}

export function CommandDialog({
  device,
  onOpenChange,
}: {
  device: DeviceEntry | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const { guard, dialog: tofuDialog } = useTofuGuard();
  const [cmd, setCmd] = useState("");
  const [shell, setShell] = useState("cmd");
  const [output, setOutput] = useState(t("（等待执行）"));
  const [state, setState] = useState("");
  const [running, setRunning] = useState(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    if (!device) {
      aliveRef.current = false;
      return;
    }
    aliveRef.current = true;
    setCmd("");
    setShell("cmd");
    setOutput(t("（等待执行）"));
    setState("");
    setRunning(false);
    return () => {
      aliveRef.current = false;
    };
  }, [device]);

  const pollJob = async (name: string, jobId: string, round: number) => {
    if (!aliveRef.current) return;
    try {
      const job = await apiGet<JobResult>(`/devices/${encodeURIComponent(name)}/job/${jobId}?wait=3`);
      if (!aliveRef.current) return;
      if (job.status === "running" && round < 40) {
        void pollJob(name, jobId, round + 1);
        return;
      }
      setState("");
      setRunning(false);
      let text =
        fmt("状态：{0}", job.status) +
        (job.exit_code != null ? `    ${t("退出码：")}${job.exit_code}` : "") +
        (job.duration != null ? `    ${t("耗时：")}${Math.round(job.duration)}s` : "") +
        "\n";
      if (job.stdout) text += `\n[stdout]\n${job.stdout}`;
      if (job.stderr) text += `\n[stderr]\n${job.stderr}`;
      setOutput(text.trim() ? text : t("（无输出）"));
    } catch (error) {
      if (!aliveRef.current) return;
      setState("");
      setRunning(false);
      setOutput(errorMessage(error, fmt));
      guard(error, name);
    }
  };

  const run = async () => {
    if (!device) return;
    if (!cmd.trim()) {
      toast(t("请输入命令"));
      return;
    }
    setRunning(true);
    setOutput(t("（等待执行）"));
    try {
      const data = await apiSend<{ job_id?: string; detached?: boolean; pid?: number }>(
        `/devices/${encodeURIComponent(device.name)}/exec`,
        "POST",
        { cmd: cmd.trim(), shell, timeout: 60 },
      );
      if (data?.detached) {
        setOutput(fmt("已分离启动（PID {0}），不回收输出", data.pid ?? "?"));
        setRunning(false);
        return;
      }
      if (!data?.job_id) {
        setOutput(t("未返回任务 ID"));
        setRunning(false);
        return;
      }
      setState(t("执行中…"));
      await pollJob(device.name, data.job_id, 0);
    } catch (error) {
      setRunning(false);
      setOutput(errorMessage(error, fmt));
      guard(error, device.name);
    }
  };

  return (
    <Dialog open={device !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[680px]">
        <DialogHeader>
          <DialogTitle>{fmt("命令 - {0}", device?.name ?? "")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <label className="w-14 shrink-0 font-medium">{t("命令")}</label>
            <Input
              value={cmd}
              placeholder={t("如：ipconfig /all")}
              autoComplete="off"
              onChange={(event) => setCmd(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void run();
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="w-14 shrink-0 font-medium">Shell</label>
            <select
              value={shell}
              onChange={(event) => setShell(event.target.value)}
              className="h-8 rounded-md border border-input bg-card px-2 text-sm"
            >
              <option value="cmd">cmd</option>
              <option value="powershell">powershell</option>
              <option value="none">{t("none（直接执行）")}</option>
            </select>
            <span className="text-xs text-muted-foreground">{t("超时默认 60 秒")}</span>
            <span className="flex-1" />
            <Button type="button" onClick={() => void run()} disabled={running}>
              {t("执行")}
            </Button>
            <span className="text-xs text-muted-foreground">{state}</span>
          </div>
          <pre className="max-h-72 overflow-auto rounded-md border border-border bg-muted/30 p-2 text-xs whitespace-pre-wrap">
            {output}
          </pre>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("关闭")}
          </Button>
        </DialogFooter>
        {tofuDialog}
      </DialogContent>
    </Dialog>
  );
}

export function ScreenshotDialog({
  device,
  onOpenChange,
}: {
  device: DeviceEntry | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const { guard, dialog: tofuDialog } = useTofuGuard();
  const [monitor, setMonitor] = useState(-1);
  const [stamp, setStamp] = useState(Date.now());
  const [state, setState] = useState("");

  useEffect(() => {
    if (!device) return;
    setMonitor(-1);
    setStamp(Date.now());
    setState("");
  }, [device]);

  const save = async () => {
    if (!device) return;
    const dir = await pick({ title: t("选择截屏保存目录"), start: "~", tip: t("截屏将保存为 PNG 文件到所选文件夹") });
    if (!dir) return;
    setState(t("正在保存…"));
    try {
      const result = await apiSend<{ saved_path: string }>(
        `/devices/${encodeURIComponent(device.name)}/screen/save`,
        "POST",
        { monitor, save_dir: dir },
      );
      setState("");
      toast(fmt("已保存：{0}", result.saved_path));
    } catch (error) {
      setState("");
      guard(error, device.name);
    }
  };

  return (
    <Dialog open={device !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[860px]">
        <DialogHeader>
          <DialogTitle>{fmt("截屏 - {0}", device?.name ?? "")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t("显示器")}</span>
          <select
            value={monitor}
            onChange={(event) => {
              setMonitor(Number(event.target.value));
              setStamp(Date.now());
            }}
            className="h-8 rounded-md border border-input bg-card px-2 text-sm"
          >
            <option value={-1}>{t("全部（虚拟桌面）")}</option>
            <option value={0}>{t("显示器 1")}</option>
            <option value={1}>{t("显示器 2")}</option>
          </select>
          <Button type="button" size="sm" onClick={() => setStamp(Date.now())}>
            {t("刷新")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void save()}>
            {t("保存到本机")}
          </Button>
          <span className="text-xs text-muted-foreground">{state}</span>
        </div>
        {device && (
          <div className="max-h-[56vh] overflow-auto rounded-md border border-border bg-muted/30 p-2">
            <img
              key={`${monitor}-${stamp}`}
              src={`/api/v1/devices/${encodeURIComponent(device.name)}/screen?monitor=${monitor}&max_width=1600&ts=${stamp}`}
              alt=""
              className="mx-auto max-w-full"
              onLoad={() => setState("")}
              onError={() => {
                setState("");
                toast(t("截屏失败：设备不可达或没有桌面会话"));
              }}
            />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("关闭")}
          </Button>
        </DialogFooter>
        {tofuDialog}
      </DialogContent>
    </Dialog>
  );
}

export function UploadDialog({
  device,
  onOpenChange,
}: {
  device: DeviceEntry | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const { guard, dialog: tofuDialog } = useTofuGuard();
  const [file, setFile] = useState<File | null>(null);
  const [remote, setRemote] = useState("");
  const [state, setState] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!device) return;
    setFile(null);
    setRemote("");
    setState("");
  }, [device]);

  const upload = async () => {
    if (!device) return;
    if (!file) {
      toast(t("请先选择文件"));
      return;
    }
    if (!remote.trim()) {
      toast(t("请填写远端目标路径"));
      return;
    }
    setBusy(true);
    setState(t("上传中…"));
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("remote_path", remote.trim());
      const result = await apiPostForm<{ path?: string; size?: number }>(
        `/devices/${encodeURIComponent(device.name)}/put`,
        form,
      );
      setState("");
      toast(fmt("已上传：{0}（{1} 字节）", result.path || remote.trim(), result.size || 0));
    } catch (error) {
      setState("");
      guard(error, device.name);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={device !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{fmt("上传文件 - {0}", device?.name ?? "")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <label className="w-16 shrink-0 font-medium">{t("本地文件")}</label>
            <input type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="w-16 shrink-0 font-medium">{t("远端路径")}</label>
            <Input
              value={remote}
              placeholder={t("目标完整路径，如 C:\\Users\\pub\\desk\\log.txt")}
              onChange={(event) => setRemote(event.target.value)}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="flex-1" />
            <Button type="button" onClick={() => void upload()} disabled={busy}>
              {t("上传")}
            </Button>
            <span className="text-xs text-muted-foreground">{state}</span>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("关闭")}
          </Button>
        </DialogFooter>
        {tofuDialog}
      </DialogContent>
    </Dialog>
  );
}

export function DownloadDialog({
  device,
  onOpenChange,
}: {
  device: DeviceEntry | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const { guard, dialog: tofuDialog } = useTofuGuard();
  const [remote, setRemote] = useState("");
  const [dir, setDir] = useState("");
  const [state, setState] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!device) return;
    setRemote("");
    setDir("");
    setState("");
  }, [device]);

  const download = async () => {
    if (!device) return;
    if (!remote.trim()) {
      toast(t("请填写远端文件路径"));
      return;
    }
    if (!dir) {
      toast(t("请先选择保存目录"));
      return;
    }
    setBusy(true);
    setState(t("下载中…"));
    try {
      const result = await apiGet<{ saved_path: string; size?: number }>(
        `/devices/${encodeURIComponent(device.name)}/get?path=${encodeURIComponent(remote.trim())}&save_dir=${encodeURIComponent(dir)}`,
      );
      setState("");
      toast(fmt("已下载：{0}（{1} 字节）", result.saved_path, result.size || 0));
    } catch (error) {
      setState("");
      guard(error, device.name);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={device !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{fmt("下载文件 - {0}", device?.name ?? "")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <label className="w-16 shrink-0 font-medium">{t("远端路径")}</label>
            <Input
              value={remote}
              placeholder={t("远端文件完整路径，如 C:\\Users\\pub\\desk\\log.txt")}
              onChange={(event) => setRemote(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="w-16 shrink-0 font-medium">{t("保存目录")}</label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={async () => {
                const picked = await pick({ title: t("选择下载保存目录"), start: "~", tip: t("文件将保存到所选文件夹（同名文件覆盖）") });
                if (picked) setDir(picked);
              }}
            >
              {t("选择文件夹…")}
            </Button>
            <span className="truncate text-xs text-muted-foreground" title={dir}>
              {dir || t("未选择")}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex-1" />
            <Button type="button" onClick={() => void download()} disabled={busy}>
              {t("下载")}
            </Button>
            <span className="text-xs text-muted-foreground">{state}</span>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("关闭")}
          </Button>
        </DialogFooter>
        {tofuDialog}
      </DialogContent>
    </Dialog>
  );
}

const TASK_STATE: Record<string, string> = {
  running: "运行中",
  done: "已完成",
  timeout: "超时",
  failed: "失败",
};

export function RemoteTasksDialog({
  device,
  onOpenChange,
}: {
  device: DeviceEntry | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const [list, setList] = useState<RemoteTaskList | null>(null);
  const [detail, setDetail] = useState<RemoteTaskDetail | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!device) return;
    setList(null);
    setDetail(null);
    setError("");
    apiGet<RemoteTaskList>(`/devices/${encodeURIComponent(device.name)}/tasks?limit=50`)
      .then(setList)
      .catch((err) => setError(errorMessage(err, fmt)));
  }, [device]);

  const openDetail = async (taskId: string) => {
    if (!device) return;
    try {
      setDetail(await apiGet<RemoteTaskDetail>(`/devices/${encodeURIComponent(device.name)}/tasks/${encodeURIComponent(taskId)}`));
    } catch (err) {
      toast(errorMessage(err, fmt));
    }
  };

  const entries = list?.entries ?? [];
  const detailText = detail
    ? fmt("状态：{0}", TASK_STATE[detail.status] ? t(TASK_STATE[detail.status]) : detail.status) +
      (detail.exit_code != null ? `    ${t("退出码：")}${detail.exit_code}` : "") +
      (detail.duration != null ? `    ${t("耗时：")}${Math.round(detail.duration)}s` : "") +
      `\n\n[cmd]\n${detail.cmd || ""}` +
      (detail.stdout ? `\n\n[stdout]\n${detail.stdout}` : "") +
      (detail.stderr ? `\n\n[stderr]\n${detail.stderr}` : "")
    : "";

  return (
    <Dialog open={device !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[860px]">
        <DialogHeader>
          <DialogTitle>{fmt("任务历史 - {0}", device?.name ?? "")}</DialogTitle>
        </DialogHeader>
        {error && <p className="text-sm text-destructive">{fmt("加载失败：{0}", error)}</p>}
        <div className="max-h-[40vh] overflow-auto rounded-md border border-border">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                <th className="w-[24%] px-3 py-1.5 font-medium">{t("开始时间")}</th>
                <th className="w-[12%] px-3 py-1.5 font-medium">{t("状态")}</th>
                <th className="w-[10%] px-3 py-1.5 font-medium">{t("退出码")}</th>
                <th className="w-[54%] px-3 py-1.5 font-medium">{t("命令")}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((task) => (
                <tr
                  key={task.id}
                  className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40"
                  onClick={() => void openDetail(task.id)}
                >
                  <td className="truncate px-3 py-1.5 text-xs text-muted-foreground">{fmtTime(task.started_at)}</td>
                  <td className="px-3 py-1.5">{TASK_STATE[task.status] ? t(TASK_STATE[task.status]) : task.status}</td>
                  <td className="px-3 py-1.5">{task.exit_code == null ? "—" : task.exit_code}</td>
                  <td className="truncate px-3 py-1.5" title={task.cmd}>
                    {task.cmd}
                  </td>
                </tr>
              ))}
              {!error && entries.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">
                    {list ? t("该设备还没有任务记录") : t("加载中…")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {entries.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {fmt("显示最近 {0} 条（共 {1} 条）", entries.length, list?.total || entries.length)}
          </p>
        )}
        {detail && (
          <div className="rounded-md border border-border p-2">
            <pre className="max-h-48 overflow-auto text-xs whitespace-pre-wrap">{detailText || t("（无内容）")}</pre>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("关闭")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
