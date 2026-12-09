import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { apiGet, apiSend } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { cn } from "@/lib/utils";
import {
  CommandDialog,
  DownloadDialog,
  RemoteTasksDialog,
  ScreenshotDialog,
  UploadDialog,
} from "./DeviceActionDialogs";
import { useDevicePairing } from "./DevicePairProvider";
import {
  AddInstanceDialog,
  InstallSkillDialog,
  ManualAddDialog,
  PairDialog,
  RuntimeSettingsDialog,
} from "./DeviceRuntimeDialogs";
import { HostCard } from "./HostCard";
import { ConnectRemoteDialog } from "./remote/ConnectRemoteDialog";
import { openRemoteWindow } from "./remote/windowSession";
import type {
  DeviceEntry,
  DeviceList,
  DeviceStatusList,
  HostStatusView,
  PoolSnapshot,
  RuntimeConfig,
  RuntimeStatus,
} from "./types";
import { useTofuGuard } from "./useTofuGuard";

const RUNTIME_STATE: Record<string, { label: string; className: string }> = {
  stopped: { label: "已停止", className: "bg-muted text-muted-foreground" },
  starting: { label: "启动中", className: "bg-warning/10 text-warning" },
  running: { label: "运行中", className: "bg-accent text-accent-foreground" },
  failed: { label: "失败", className: "bg-destructive/10 text-destructive" },
};

function fmtTime(ts: number | null | undefined): string {
  if (!ts) return "—";
  try {
    return new Date(ts * 1000).toLocaleString();
  } catch {
    return "—";
  }
}

function StateBadge({ state }: { state: string }) {
  const { t } = useI18n();
  const item = RUNTIME_STATE[state] ?? { label: state, className: "bg-muted text-muted-foreground" };
  return (
    <span className={cn("inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium", item.className)}>
      {t(item.label)}
    </span>
  );
}

type ActionKind = "exec" | "screen" | "put" | "get" | "tasks";

export function DevicesPage() {
  const { t, fmt } = useI18n();
  const { ensureStarted } = useDevicePairing();
  const { guard, dialog: tofuDialog } = useTofuGuard();

  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [pool, setPool] = useState<PoolSnapshot | null>(null);
  const [devices, setDevices] = useState<DeviceEntry[] | null>(null);
  const [statuses, setStatuses] = useState<DeviceStatusList["devices"]>([]);

  const [runtimeSettings, setRuntimeSettings] = useState<{ open: boolean; config: RuntimeConfig | null }>({
    open: false,
    config: null,
  });
  const [instanceAddOpen, setInstanceAddOpen] = useState(false);
  const [manualAddOpen, setManualAddOpen] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [pairTarget, setPairTarget] = useState<{ ip: string; port: number } | null>(null);
  const [action, setAction] = useState<{ kind: ActionKind; device: DeviceEntry } | null>(null);
  const [stopRuntimeOpen, setStopRuntimeOpen] = useState(false);
  const [stopInstance, setStopInstance] = useState<string | null>(null);
  const [removeInstance, setRemoveInstance] = useState<string | null>(null);
  const [forgetTarget, setForgetTarget] = useState<string | null>(null);
  const [remoteTarget, setRemoteTarget] = useState<DeviceEntry | null>(null);
  const [host, setHost] = useState<HostStatusView | null>(null);
  const [hostBusy, setHostBusy] = useState(false);
  const [hostCmd, setHostCmd] = useState<"reset" | "forget" | null>(null);
  const [hostCmdBusy, setHostCmdBusy] = useState(false);

  const refreshAll = useCallback(() => {
    apiGet<HostStatusView>("/devices/host")
      .then(setHost)
      .catch(() => {});
    apiGet<RuntimeStatus>("/devices/runtime")
      .then(setRuntime)
      .catch(() => {});
    apiGet<PoolSnapshot>("/devices/pool")
      .then(setPool)
      .catch(() => {});
    apiGet<DeviceStatusList>("/devices/status")
      .then((data) => setStatuses(data.devices || []))
      .catch(() => {});
    apiGet<DeviceList>("/devices")
      .then((data) => setDevices(data.devices || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    ensureStarted();
    refreshAll();
    const timer = setInterval(refreshAll, 2000);
    return () => clearInterval(timer);
  }, [ensureStarted, refreshAll]);

  const startRuntime = async () => {
    try {
      await apiSend("/devices/runtime/start", "POST");
      toast(t("启动指令已下发"));
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const stopRuntime = async () => {
    setStopRuntimeOpen(false);
    try {
      await apiSend("/devices/runtime/stop", "POST");
      toast(t("已停止"));
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const toggleHost = async (on: boolean) => {
    setHostBusy(true);
    try {
      const data = await apiSend<HostStatusView>(
        on ? "/devices/host/start" : "/devices/host/stop",
        "POST",
      );
      setHost(data);
      toast(on ? t("被控端已启动") : t("被控端已停止"));
    } catch (error) {
      toast(errorMessage(error, fmt));
      refreshAll();
    } finally {
      setHostBusy(false);
    }
  };

  const runHostCmd = async () => {
    if (!hostCmd) return;
    setHostCmdBusy(true);
    try {
      const data = await apiSend<{ ok: boolean; codes: HostStatusView["codes"] }>(
        hostCmd === "reset" ? "/devices/host/pairing/reset" : "/devices/host/pairing/forget",
        "POST",
      );
      setHost((prev) => (prev ? { ...prev, codes: data.codes } : prev));
      toast(hostCmd === "reset" ? t("已更换配对码") : t("已忘记已配对设备"));
      setHostCmd(null);
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    } finally {
      setHostCmdBusy(false);
    }
  };

  const startInstance = async (name: string) => {
    try {
      await apiSend(`/devices/runtime/instances/${encodeURIComponent(name)}/start`, "POST");
      toast(t("启动指令已下发"));
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const doStopInstance = async () => {
    if (!stopInstance) return;
    const name = stopInstance;
    setStopInstance(null);
    try {
      await apiSend(`/devices/runtime/instances/${encodeURIComponent(name)}/stop`, "POST");
      toast(t("已停止"));
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const doRemoveInstance = async () => {
    if (!removeInstance) return;
    const name = removeInstance;
    setRemoveInstance(null);
    const names = (runtime?.instances || []).map((item) => item.name).filter((item) => item !== name);
    try {
      await apiSend("/devices/runtime/config", "PUT", { instances: names });
      toast(t("已保存"));
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const ping = async (name: string) => {
    try {
      const data = await apiSend<{ node_version?: string }>(
        `/devices/${encodeURIComponent(name)}/ping`,
        "POST",
      );
      toast(data?.node_version ? fmt("设备在线（node v{0}）", data.node_version) : t("设备在线"));
    } catch (error) {
      guard(error, name);
    }
  };

  const doForget = async () => {
    if (!forgetTarget) return;
    const name = forgetTarget;
    setForgetTarget(null);
    try {
      await apiSend(`/devices/${encodeURIComponent(name)}/forget`, "POST");
      toast(t("已忘记"));
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const removeManual = async (ip: string, port: number) => {
    try {
      await apiSend("/devices/pool/manual", "DELETE", { ip, port });
      refreshAll();
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const openRuntimeSettings = async () => {
    try {
      const config = await apiGet<RuntimeConfig>("/devices/runtime/config");
      setRuntimeSettings({ open: true, config });
    } catch (error) {
      toast(errorMessage(error, fmt));
    }
  };

  const poolRows = [
    ...(pool?.entries || []).map((entry) => ({ ...entry, manual: false })),
    ...(pool?.manual || []).map((entry) => ({
      device_id: "",
      ip: entry.ip,
      port: entry.port,
      hostname: entry.label || "",
      version: "",
      online: null as boolean | null,
      last_seen: entry.added_at,
      manual: true,
    })),
  ];

  const statusMap: Record<string, DeviceStatusList["devices"][number] | undefined> = {};
  for (const item of statuses) statusMap[item.device] = item;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t("本机被控端（node）")}</h2>
          <span className="flex-1" />
          <Button type="button" size="sm" onClick={() => void startRuntime()}>
            {t("启动")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setStopRuntimeOpen(true)}>
            {t("停止")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setInstanceAddOpen(true)}>
            {t("添加实例")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => void openRuntimeSettings()}>
            {t("运行时设置")}
          </Button>
        </div>

        {runtime ? (
          <div className="mt-3 space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <StateBadge state={runtime.state} />
              <span>{runtime.port ? fmt("端口 {0}", runtime.port) : t("端口未就绪")}</span>
              {runtime.pid ? <span>PID {runtime.pid}</span> : null}
              <span className="flex-1" />
              <span className="text-xs text-muted-foreground">
                {runtime.cert_ready ? t("证书就绪") : t("证书缺失")}
              </span>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-1 text-xs text-muted-foreground">
              <span>{t("node.py：")}</span>
              <span className="break-all" title={runtime.node_path}>
                {runtime.node_path || t("未找到，请在运行时设置中指定")}
              </span>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-1 text-xs text-muted-foreground">
              <span>{t("发现广播监听：")}</span>
              <span>
                {runtime.listener?.bound
                  ? fmt("已开启（UDP {0}）", runtime.listener.port)
                  : runtime.listener?.error
                    ? fmt("未开启：{0}", runtime.listener.error)
                    : t("未开启")}
              </span>
            </div>
            {(runtime.log || []).length > 0 && (
              <div className="max-h-28 overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono text-[11px] leading-5 whitespace-pre-wrap text-muted-foreground">
                {(runtime.log || []).slice(-6).map((line, index) => (
                  <div key={index}>{line}</div>
                ))}
              </div>
            )}
            {(runtime.instances || []).length > 0 && (
              <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {(runtime.instances || []).map((instance) => (
                  <div key={instance.name} className="rounded-md border border-border p-3">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{instance.name}</span>
                      <StateBadge state={instance.state} />
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {instance.port ? fmt("端口 {0}", instance.port) : t("端口未就绪")}
                      {instance.pid ? ` · PID ${instance.pid}` : ""}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button type="button" size="xs" onClick={() => void startInstance(instance.name)}>
                        {t("启动")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setStopInstance(instance.name)}
                      >
                        {t("停止")}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="text-destructive"
                        onClick={() => setRemoveInstance(instance.name)}
                      >
                        {t("移除")}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-3 rounded-md border border-dashed border-border py-6 text-center text-sm text-muted-foreground">
            {t("加载中…")}
          </div>
        )}
      </section>

      <HostCard
        status={host}
        busy={hostBusy}
        onToggle={(on) => void toggleHost(on)}
        onPairingReset={() => setHostCmd("reset")}
        onPairingForget={() => setHostCmd("forget")}
      />

      <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t("已配对设备")}</h2>
          <span className="flex-1" />
          <Button type="button" size="sm" variant="outline" onClick={() => setInstallOpen(true)}>
            {t("安装控制技能")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={refreshAll}>
            {t("刷新")}
          </Button>
        </div>

        {devices === null ? (
          <div className="mt-3 rounded-md border border-dashed border-border py-8 text-center text-sm text-muted-foreground">
            {t("加载中…")}
          </div>
        ) : devices.length === 0 ? (
          <div className="mt-3 rounded-md border border-dashed border-border py-8 text-center text-sm text-muted-foreground">
            {t("还没有已配对设备。在下方发现列表点「发起配对」，对方确认后输入配对码即可建立连接")}
          </div>
        ) : (
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            {devices.map((device) => {
              const status = statusMap[device.name];
              const latest = status?.sessions?.[0];
              return (
                <article key={device.name} className="rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold">{device.name}</span>
                    <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-secondary-foreground">
                      {device.identity || "default"}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>
                      {device.ip}:{device.port}
                    </span>
                    {device.hostname ? <span>{device.hostname}</span> : null}
                    {device.device_id ? <span>ID {device.device_id}</span> : null}
                    <span>{fmt("配对于 {0}", fmtTime(device.added_at))}</span>
                  </div>
                  {latest ? (
                    <div
                      className={cn(
                        "mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded px-2 py-1 text-xs",
                        latest.stale ? "bg-warning/10 text-warning" : "bg-muted/60 text-muted-foreground",
                      )}
                    >
                      <span>{t("最新状态：")}</span>
                      <span className="text-foreground">{latest.event_label || latest.event}</span>
                      <span>{latest.state_label || latest.state}</span>
                      {latest.agent ? <span>{latest.agent}</span> : null}
                      <span>{fmtTime(latest.ts)}</span>
                      {latest.stale ? (
                        <span className="rounded bg-warning/15 px-1 text-[10px] font-medium">
                          {t("已过时")}
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <div className="mt-2 rounded bg-muted/60 px-2 py-1 text-xs text-muted-foreground">
                      {t("最新状态：暂无状态")}
                    </div>
                  )}
                  {status?.last_error ? (
                    <div className="mt-1.5 rounded bg-destructive/5 px-2 py-1 text-xs break-all text-destructive">
                      {fmt("拉取失败：{0}", status.last_error)}
                    </div>
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setRemoteTarget(device)}
                    >
                      {t("远程桌面")}
                    </Button>
                    {(
                      [
                        ["exec", t("命令")],
                        ["screen", t("截屏")],
                        ["put", t("上传")],
                        ["get", t("下载")],
                        ["tasks", t("任务历史")],
                      ] as Array<[ActionKind, string]>
                    ).map(([kind, label]) => (
                      <Button
                        key={kind}
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setAction({ kind, device })}
                      >
                        {label}
                      </Button>
                    ))}
                    <Button type="button" size="xs" variant="outline" onClick={() => void ping(device.name)}>
                      {t("探活")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="text-destructive"
                      onClick={() => setForgetTarget(device.name)}
                    >
                      {t("忘记")}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t("发现的设备（同一局域网，尚未配对）")}</h2>
          <span className="flex-1" />
          <Button type="button" size="sm" variant="outline" onClick={() => setManualAddOpen(true)}>
            {t("手动添加 IP")}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={refreshAll}>
            {t("刷新")}
          </Button>
        </div>

        {pool === null ? (
          <div className="mt-3 rounded-md border border-dashed border-border py-8 text-center text-sm text-muted-foreground">
            {t("加载中…")}
          </div>
        ) : poolRows.length === 0 ? (
          <div className="mt-3 rounded-md border border-dashed border-border py-8 text-center text-sm text-muted-foreground">
            {t("暂未发现设备。确认对方已安装并启动，或点「手动添加 IP」")}
          </div>
        ) : (
          <div className="mt-3 overflow-hidden rounded-md border border-border">
            <table className="w-full table-fixed text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/50 text-left text-xs text-muted-foreground">
                  <th className="w-[10%] px-3 py-1.5 font-medium">{t("状态")}</th>
                  <th className="w-[18%] px-3 py-1.5 font-medium">{t("主机名")}</th>
                  <th className="w-[17%] px-3 py-1.5 font-medium">{t("地址")}</th>
                  <th className="w-[10%] px-3 py-1.5 font-medium">{t("版本")}</th>
                  <th className="w-[17%] px-3 py-1.5 font-medium">{t("设备 ID")}</th>
                  <th className="w-[14%] px-3 py-1.5 font-medium">{t("最近出现")}</th>
                  <th className="w-[14%] px-3 py-1.5 text-right font-medium">{t("操作")}</th>
                </tr>
              </thead>
              <tbody>
                {poolRows.map((entry) => {
                  const online = entry.online;
                  return (
                    <tr key={`${entry.ip}:${entry.port}`} className="border-b border-border last:border-0">
                      <td className="px-3 py-1.5">
                        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          {online !== null && (
                            <span
                              className={cn(
                                "size-1.5 rounded-full",
                                online ? "bg-success" : "bg-muted-foreground/40",
                              )}
                              aria-hidden
                            />
                          )}
                          {online === null ? "—" : online ? t("在线") : t("离线")}
                        </span>
                      </td>
                      <td className="truncate px-3 py-1.5" title={entry.hostname || undefined}>
                        {entry.hostname || "—"}
                      </td>
                      <td className="truncate px-3 py-1.5 font-mono text-xs" title={`${entry.ip}:${entry.port}`}>
                        {entry.ip}:{entry.port}
                      </td>
                      <td className="truncate px-3 py-1.5" title={entry.version || undefined}>
                        {entry.version || "—"}
                      </td>
                      <td className="truncate px-3 py-1.5 font-mono text-xs" title={entry.device_id || undefined}>
                        {entry.device_id || "—"}
                      </td>
                      <td className="truncate px-3 py-1.5 text-xs text-muted-foreground">
                        {fmtTime(entry.last_seen)}
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex justify-end gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setPairTarget({ ip: entry.ip, port: entry.port })}
                          >
                            {t("发起配对")}
                          </Button>
                          {entry.manual ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => void removeManual(entry.ip, entry.port)}
                            >
                              {t("移除")}
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-3 space-y-0.5 text-xs text-muted-foreground">
          <p>{t("配对说明：在对方设备的「设备互联」页确认请求后，这里输入它展示的 6 位配对码。")}</p>
          <p>{t("发现列表只提供连接线索，未经确认不会建立连接。")}</p>
        </div>
      </section>

      <RuntimeSettingsDialog
        open={runtimeSettings.open}
        onOpenChange={(open) => setRuntimeSettings((current) => ({ ...current, open }))}
        config={runtimeSettings.config}
        onSaved={refreshAll}
      />
      <AddInstanceDialog
        open={instanceAddOpen}
        onOpenChange={setInstanceAddOpen}
        current={(runtime?.instances || []).map((item) => item.name)}
        onSaved={refreshAll}
      />
      <ManualAddDialog open={manualAddOpen} onOpenChange={setManualAddOpen} onAdded={refreshAll} />
      <InstallSkillDialog open={installOpen} onOpenChange={setInstallOpen} />
      <PairDialog
        open={pairTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPairTarget(null);
        }}
        target={pairTarget}
        onPaired={refreshAll}
      />

      <CommandDialog
        device={action?.kind === "exec" ? action.device : null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
      />
      <ScreenshotDialog
        device={action?.kind === "screen" ? action.device : null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
      />
      <UploadDialog
        device={action?.kind === "put" ? action.device : null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
      />
      <DownloadDialog
        device={action?.kind === "get" ? action.device : null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
      />
      <RemoteTasksDialog
        device={action?.kind === "tasks" ? action.device : null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
      />

      {remoteTarget ? (
        <ConnectRemoteDialog
          open
          device={remoteTarget}
          onClose={() => setRemoteTarget(null)}
          onConnected={(result) => {
            const device = remoteTarget;
            setRemoteTarget(null);
            if (!device) return;
            // 远程桌面走独立窗口：会话写入 localStorage，新窗口凭设备名取用
            void openRemoteWindow({
              device: device.name,
              uiUrl: result.uiUrl,
              role: result.role,
              sessionId: result.sessionId || "",
              sid: result.sid,
              officialRelay: Boolean(result.officialRelay),
              clipboardMode: result.clipboardMode,
            }).then((ok) => {
              if (ok) return;
              toast(t("无法打开远程桌面窗口"));
              void apiSend(
                `/devices/${encodeURIComponent(device.name)}/remote/disconnect`,
                "POST",
                { sid: result.sid },
              ).catch(() => {
                // 窗口打不开时尽力断开，避免占用被控端会话名额
              });
            });
          }}
        />
      ) : null}

      <ConfirmDialog
        open={hostCmd !== null}
        onOpenChange={(open) => {
          if (!open) setHostCmd(null);
        }}
        title={hostCmd === "reset" ? t("更换配对码？") : t("忘记所有已配对设备？")}
        description={
          hostCmd === "reset"
            ? t("之前发出的配对码将立即失效；已配对的设备不受影响。")
            : t("已配对的控制端将被清除，下次连接需要重新输入配对码。")
        }
        confirmText={hostCmd === "reset" ? t("更换配对码") : t("忘记已配对设备")}
        destructive={hostCmd === "forget"}
        busy={hostCmdBusy}
        onConfirm={() => void runHostCmd()}
      />
      <ConfirmDialog
        open={stopRuntimeOpen}
        onOpenChange={setStopRuntimeOpen}
        title={t("停止 node")}
        description={t("停止本机被控端？其他设备将无法连接本机。")}
        onConfirm={() => void stopRuntime()}
      />
      <ConfirmDialog
        open={stopInstance !== null}
        onOpenChange={(open) => {
          if (!open) setStopInstance(null);
        }}
        title={t("停止实例")}
        description={stopInstance ? fmt("停止实例「{0}」？依赖它的设备将无法连接本机。", stopInstance) : ""}
        onConfirm={() => void doStopInstance()}
      />
      <ConfirmDialog
        open={removeInstance !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveInstance(null);
        }}
        title={t("移除实例")}
        description={removeInstance ? fmt("移除实例「{0}」？进程将被停止并从清单移除。", removeInstance) : ""}
        destructive
        onConfirm={() => void doRemoveInstance()}
      />
      <ConfirmDialog
        open={forgetTarget !== null}
        onOpenChange={(open) => {
          if (!open) setForgetTarget(null);
        }}
        title={t("忘记设备")}
        description={
          forgetTarget
            ? fmt("忘记设备「{0}」？将删除本机保存的配对凭据，再次连接需重新配对。", forgetTarget)
            : ""
        }
        destructive
        onConfirm={() => void doForget()}
      />
      {tofuDialog}
    </div>
  );
}
