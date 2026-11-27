import { useEffect, useState } from "react";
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
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { useDirPicker } from "@/lib/dir-picker";
import type { DeviceEntry, InstallSkillResult, PairBegin, RuntimeConfig } from "./types";

export function RuntimeSettingsDialog({
  open,
  onOpenChange,
  config,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: RuntimeConfig | null;
  onSaved: () => void;
}) {
  const { t, fmt } = useI18n();
  const [form, setForm] = useState<RuntimeConfig | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && config) setForm({ ...config });
  }, [open, config]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await apiSend("/devices/runtime/config", "PUT", {
        node_path: form.node_path.trim(),
        python: form.python.trim(),
        cert_tool: form.cert_tool.trim(),
        extra_args: form.extra_args,
        auto_start: form.auto_start,
      });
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("运行时设置")}</DialogTitle>
        </DialogHeader>
        {form && (
          <div className="space-y-3 text-sm">
            {(
              [
                [t("node.py 路径"), "node_path", t("留空自动探测（安装目录 node_runtime/node.py）")],
                [t("Python 解释器"), "python", t("留空自动探测")],
                [t("gen_cert.ps1 路径"), "cert_tool", t("留空随 node.py 自动探测")],
              ] as Array<[string, "node_path" | "python" | "cert_tool", string]>
            ).map(([label, key, placeholder]) => (
              <label key={key} className="flex flex-wrap items-center gap-2">
                <span className="w-28 shrink-0 font-medium">{label}</span>
                <Input
                  value={form[key] ?? ""}
                  placeholder={placeholder}
                  onChange={(event) => setForm({ ...form, [key]: event.target.value })}
                />
              </label>
            ))}
            <label className="flex flex-wrap items-center gap-2">
              <span className="w-28 shrink-0 font-medium">{t("附加参数")}</span>
              <Input
                value={form.extra_args.join(" ")}
                placeholder={t("空格分隔，如：--port 51888")}
                onChange={(event) =>
                  setForm({ ...form, extra_args: event.target.value.split(/\s+/).filter(Boolean) })
                }
              />
            </label>
            <label className="flex items-center gap-2 pl-28">
              <input
                type="checkbox"
                className="size-4 accent-success"
                checked={form.auto_start}
                onChange={(event) => setForm({ ...form, auto_start: event.target.checked })}
              />
              {t("应用启动时自动拉起本机被控端")}
            </label>
          </div>
        )}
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

export function AddInstanceDialog({
  open,
  onOpenChange,
  current,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: string[];
  onSaved: () => void;
}) {
  const { t, fmt } = useI18n();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setName("");
  }, [open]);

  const add = async () => {
    const value = name.trim();
    if (!value) {
      toast(t("请填写实例名"));
      return;
    }
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(value)) {
      toast(t("实例名限字母、数字、连字符或下划线（最长 32 位）"));
      return;
    }
    if (current.includes(value)) {
      toast(t("实例已存在"));
      return;
    }
    setSaving(true);
    try {
      await apiSend("/devices/runtime/config", "PUT", { instances: [...current, value] });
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{t("添加实例")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-16 shrink-0 font-medium">{t("实例名")}</span>
            <Input
              value={name}
              autoComplete="off"
              placeholder={t("字母/数字/连字符/下划线，最长 32 位")}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void add();
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t("每个实例是独立的被控端设备，端口自动顺延")}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("取消")}
          </Button>
          <Button type="button" onClick={() => void add()} disabled={saving}>
            {t("添加")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ManualAddDialog({
  open,
  onOpenChange,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
}) {
  const { t, fmt } = useI18n();
  const [ip, setIp] = useState("");
  const [port, setPort] = useState("51888");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setIp("");
      setPort("51888");
    }
  }, [open]);

  const add = async () => {
    setSaving(true);
    try {
      await apiSend("/devices/pool/manual", "POST", {
        ip: ip.trim(),
        port: Number(port) || 51888,
      });
      onOpenChange(false);
      onAdded();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{t("手动添加 IP")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-16 shrink-0 font-medium">{t("IP 地址")}</span>
            <Input value={ip} placeholder={t("如 192.168.3.20")} onChange={(event) => setIp(event.target.value)} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-16 shrink-0 font-medium">{t("端口")}</span>
            <Input value={port} onChange={(event) => setPort(event.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground">{t("广播不可达（跨网段）时手动填地址")}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("取消")}
          </Button>
          <Button type="button" onClick={() => void add()} disabled={saving}>
            {t("添加")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PairDialog({
  open,
  onOpenChange,
  target,
  onPaired,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: { ip: string; port: number } | null;
  onPaired: () => void;
}) {
  const { t, fmt } = useI18n();
  const [begin, setBegin] = useState<PairBegin | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !target) return;
    setBegin(null);
    setCode("");
    setError("");
    apiSend<PairBegin>("/devices/pair/begin", "POST", target)
      .then(setBegin)
      .catch((err) => setError(errorMessage(err, fmt)));
  }, [open, target?.ip, target?.port]);

  const confirm = async () => {
    if (!target) return;
    if (!/^\d{6}$/.test(code.trim())) {
      setError(t("请输入 6 位数字配对码"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const entry = await apiSend<DeviceEntry>("/devices/pair/confirm", "POST", {
        ip: target.ip,
        port: target.port,
        code: code.trim(),
      });
      toast(fmt("配对成功：{0}", entry?.name || target.ip));
      onOpenChange(false);
      onPaired();
    } catch (err) {
      setError(errorMessage(err, fmt));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{fmt("配对 {0}:{1}", target?.ip ?? "", target?.port ?? "")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p className="text-muted-foreground">
            {t("请在对方设备的「设备互联」页确认本次配对，然后输入它展示的 6 位配对码。")}
          </p>
          <p className="text-xs text-muted-foreground">
            {begin ? fmt("请求有效期至 {0}", new Date(begin.expires_at * 1000).toLocaleString()) : ""}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-14 shrink-0 font-medium">{t("配对码")}</span>
            <Input
              value={code}
              maxLength={6}
              autoComplete="off"
              placeholder={t("6 位数字")}
              onChange={(event) => setCode(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void confirm();
              }}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("取消")}
          </Button>
          <Button type="button" onClick={() => void confirm()} disabled={busy || !begin}>
            {t("确认配对")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function InstallSkillDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const { pick } = useDirPicker();
  const [scope, setScope] = useState<"global" | "project" | "custom">("global");
  const [projects, setProjects] = useState<string[] | "error" | null>(null);
  const [projectPath, setProjectPath] = useState("");
  const [customDir, setCustomDir] = useState("");
  const [result, setResult] = useState<InstallSkillResult | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setScope("global");
    setCustomDir("");
    setResult(null);
    setProjects(null);
    setProjectPath("");
    apiGet<{ projects?: Array<{ path: string }> }>("/devices/skills/project-roots")
      .then((data) => {
        const list = (data?.projects || []).map((item) => item.path);
        setProjects(list);
        setProjectPath(list[0] || "");
      })
      .catch(() => setProjects("error"));
  }, [open]);

  const install = async () => {
    const body: Record<string, string> = { scope };
    if (scope === "project") {
      if (!projectPath) {
        toast(t("尚无已注册项目，请改选全局或自定义目录"));
        return;
      }
      body.project_path = projectPath;
    }
    if (scope === "custom") {
      if (!customDir.trim()) {
        toast(t("请填写目录路径"));
        return;
      }
      body.custom_dir = customDir.trim();
    }
    setBusy(true);
    setResult(null);
    try {
      setResult(await apiSend<InstallSkillResult>("/devices/install-skill", "POST", body));
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>{t("安装控制技能")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            {t("把 CrossDevice 控制技能安装到 Agent 技能目录，工作空间内的 Agent 即可发现并使用已配对设备的能力。")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-20 shrink-0 font-medium">{t("安装范围")}</span>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="dev-skill-scope"
                className="accent-success"
                checked={scope === "global"}
                onChange={() => setScope("global")}
              />
              {t("全局技能库（九端通用）")}
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="dev-skill-scope"
                className="accent-success"
                checked={scope === "project"}
                onChange={() => setScope("project")}
              />
              {t("项目目录")}
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                name="dev-skill-scope"
                className="accent-success"
                checked={scope === "custom"}
                onChange={() => setScope("custom")}
              />
              {t("自定义目录")}
            </label>
          </div>
          {scope === "project" && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-20 shrink-0 font-medium">{t("选择项目")}</span>
              <select
                value={projectPath}
                onChange={(event) => setProjectPath(event.target.value)}
                className="h-8 min-w-64 flex-1 rounded-md border border-input bg-card px-2 text-sm"
              >
                {projects === null ? (
                  <option value="">{t("加载中…")}</option>
                ) : projects === "error" ? (
                  <option value="">{t("（项目列表加载失败）")}</option>
                ) : projects.length === 0 ? (
                  <option value="">{t("（尚无已注册项目，先在技能管理页注册）")}</option>
                ) : (
                  projects.map((path) => (
                    <option key={path} value={path}>
                      {path}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}
          {scope === "custom" && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-20 shrink-0 font-medium">{t("目录路径")}</span>
              <Input
                value={customDir}
                placeholder={t("绝对路径，如 D:\\work\\demo")}
                autoComplete="off"
                onChange={(event) => setCustomDir(event.target.value)}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={async () => {
                  const picked = await pick({ title: t("选择目录") });
                  if (picked) setCustomDir(picked);
                }}
              >
                {t("选择目录")}
              </Button>
            </div>
          )}
          <div className="flex items-center gap-2">
            <span className="flex-1" />
            <Button type="button" onClick={() => void install()} disabled={busy}>
              {t("确认安装")}
            </Button>
          </div>
          {result && (
            <div className="space-y-1 rounded-md border border-border p-2 text-xs">
              {result.installed.length > 0 && (
                <>
                  <p>{fmt("已安装到 {0} 个技能目录：", result.installed.length)}</p>
                  {result.installed.map((item) => (
                    <p key={`${item.tool}-${item.path}`} className="break-all text-muted-foreground">
                      　[{item.tool}] {item.path}
                    </p>
                  ))}
                </>
              )}
              {result.skipped.length > 0 && (
                <>
                  <p>{fmt("已跳过 {0} 个（同名已存在，未覆盖）：", result.skipped.length)}</p>
                  {result.skipped.map((item) => (
                    <p key={`${item.tool}-${item.path}`} className="break-all text-warning">
                      　[{item.tool}] {item.reason}
                    </p>
                  ))}
                </>
              )}
              {result.installed.length === 0 && result.skipped.length === 0 && (
                <p className="text-muted-foreground">{t("没有可安装的目标目录。")}</p>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("关闭")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
