// 跨网远控的连接入口：中转配置、控制码与配对码、身份绑定确认（DD-4）。
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { apiGet, apiSend, ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/errors";

import type { DeviceEntry } from "../types";
import type {
  RemoteConfigView,
  RemoteConnectInput,
  RemoteConnectResult,
  RemoteStatusView,
  RemoteTakeoverResult,
} from "./apiTypes";
import { readClipboardSyncPref, writeClipboardSyncPref } from "./clipboardPref";
import { remoteErrorText } from "./errors";

interface Props {
  open: boolean;
  device: DeviceEntry;
  onClose: () => void;
  onConnected: (result: RemoteConnectResult) => void;
}

function errorCode(error: unknown): string {
  if (error instanceof ApiError) return error.errorCode || "";
  return "";
}

export function ConnectRemoteDialog({ open, device, onClose, onConnected }: Props) {
  const { t, fmt } = useI18n();
  const [status, setStatus] = useState<RemoteStatusView | null>(null);
  const [code, setCode] = useState("");
  const [rememberedCode, setRememberedCode] = useState("");
  const [pairing, setPairing] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [pending, setPending] = useState<RemoteConnectResult | null>(null);
  const [relay, setRelay] = useState("");
  const [relayPin, setRelayPin] = useState("");
  const [configBusy, setConfigBusy] = useState(false);
  // 已配置时仍允许改中继（官方默认 / 自定义切换）
  const [editingConfig, setEditingConfig] = useState(false);
  // 剪贴板同步：默认开，记住上次选择（决策 D1）
  const [clipboardSync, setClipboardSync] = useState(readClipboardSyncPref);

  const load = useCallback(() => {
    apiGet<RemoteStatusView>(`/devices/${encodeURIComponent(device.name)}/remote/status`)
      .then((data) => {
        setStatus(data);
        setRelay(data.config.relay || "");
        setRelayPin(data.config.relayPin || "");
        // 上次连成功时后端记下的控制码：直接带入，已配对设备即可一键连接
        const remembered = data.binding?.lastCode || "";
        setRememberedCode(remembered);
        if (remembered) setCode((current) => current || remembered);
      })
      .catch(() => setStatus(null));
  }, [device.name]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPending(null);
    setCode("");
    setRememberedCode("");
    setPairing("");
    setEditingConfig(false);
    load();
  }, [open, load]);

  const saveConfig = async () => {
    setConfigBusy(true);
    setError(null);
    try {
      await apiSend<RemoteConfigView>("/devices/remote/config", "PUT", {
        relay,
        relayPin,
      });
      setEditingConfig(false);
      load();
    } catch (e) {
      setError({ code: errorCode(e), message: errorMessage(e, fmt) });
    } finally {
      setConfigBusy(false);
    }
  };

  const useDefaultRelay = () => {
    setRelay(status?.config.defaultRelay || "");
    setRelayPin(status?.config.defaultPin || "");
  };

  // 默认直接以控制状态进入：连接成功后自动接管输入控制（失败则按只读打开）
  const finish = async (result: RemoteConnectResult): Promise<RemoteConnectResult> => {
    if (result.role === "controller") return result;
    try {
      const takeover = await apiSend<RemoteTakeoverResult>(
        `/devices/${encodeURIComponent(device.name)}/remote/takeover`,
        "POST",
        { sid: result.sid },
      );
      return {
        ...result,
        role: "controller",
        uiUrl: takeover.uiUrl,
        uiToken: takeover.uiToken,
        sessionId: takeover.sessionId,
      };
    } catch {
      return result;
    }
  };

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      writeClipboardSyncPref(clipboardSync);
      const body: RemoteConnectInput = {
        code: code.trim(),
        pairing: pairing.trim() || undefined,
        settings: { width: 1920, height: 1080, fps: 60, bitrateKbps: 14000 },
        clipboardSync,
      };
      const result = await apiSend<RemoteConnectResult>(
        `/devices/${encodeURIComponent(device.name)}/remote/connect`,
        "POST",
        body,
      );
      if (result.bindingRequired) {
        setPending(result);
      } else {
        onConnected(await finish(result));
      }
    } catch (e) {
      setError({
        code: errorCode(e),
        message: remoteErrorText(errorCode(e), errorMessage(e, fmt)),
      });
    } finally {
      setBusy(false);
    }
  };

  const confirmBinding = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/devices/${encodeURIComponent(device.name)}/remote/bind`, "POST", {
        hostKey: pending.hostKey,
        confirm: true,
      });
      onConnected(await finish(pending));
    } catch (e) {
      setError({ code: errorCode(e), message: remoteErrorText(errorCode(e), errorMessage(e, fmt)) });
    } finally {
      setBusy(false);
    }
  };

  const resetTrust = async () => {
    setBusy(true);
    try {
      await apiSend(`/devices/${encodeURIComponent(device.name)}/remote/trust/reset`, "POST");
      setError(null);
      setPending(null);
      load();
    } catch (e) {
      setError({ code: errorCode(e), message: errorMessage(e, fmt) });
    } finally {
      setBusy(false);
    }
  };

  const configured = status?.config.configured ?? true;
  const hasDefault = Boolean(status?.config.hasDefault);
  const showConfig = !configured || editingConfig;
  const needPairing = error?.code === "PAIRING_REQUIRED";
  const keyChanged = error?.code === "HOST_KEY_CHANGED";
  const customDefaultDiffers =
    hasDefault && (relay !== (status?.config.defaultRelay || "") ||
      relayPin !== (status?.config.defaultPin || ""));

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{fmt("远程桌面 · {0}", device.name)}</DialogTitle>
          <DialogDescription>
            {t("经 Airhand 加密会话连接对方的控制码；画面与键鼠在本机浏览器内直连处理")}
          </DialogDescription>
        </DialogHeader>

        {showConfig ? (
          <div className="space-y-3">
            {!configured ? (
              <p className="rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">
                {t("尚未配置 Airhand 中转服务器：填写中继地址与证书指纹即可启用跨网远控（自建中继的证书指纹见其启动日志）")}
              </p>
            ) : (
              <p className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                {t("可改用自建中继；保存空地址即恢复官方默认中继")}
              </p>
            )}
            <label className="block text-xs text-muted-foreground">
              {t("中转服务器地址（host:port）")}
              <Input
                className="mt-1"
                value={relay}
                onChange={(e) => setRelay(e.target.value)}
                placeholder="127.0.0.1:4433"
              />
            </label>
            <label className="block text-xs text-muted-foreground">
              {t("服务器证书指纹（64 位十六进制，可留空首次信任）")}
              <Input
                className="mt-1"
                value={relayPin}
                onChange={(e) => setRelayPin(e.target.value)}
                placeholder="717c…"
              />
            </label>
            {error ? (
              <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {t(error.message)}
              </p>
            ) : null}
            <DialogFooter>
              {hasDefault ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={configBusy || !customDefaultDiffers}
                  onClick={useDefaultRelay}
                >
                  {t("恢复官方默认中继")}
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={onClose}>
                {t("取消")}
              </Button>
              <Button type="button" disabled={configBusy} onClick={() => void saveConfig()}>
                {configBusy ? t("保存中…") : t("保存配置")}
              </Button>
            </DialogFooter>
          </div>
        ) : pending ? (
          <div className="space-y-3">
            <p className="rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">
              {pending.bound
                ? t("对端身份已变化，需要重新确认后才能继续")
                : t("首次连接需要确认对方身份：核对安全码与对方 Airhand 窗口显示的一致")}
            </p>
            <div className="rounded-md border border-border bg-muted/40 px-3 py-3">
              <div className="text-xs text-muted-foreground">{t("安全码")}</div>
              <div className="mt-1 font-mono text-lg tracking-widest">{pending.safety}</div>
              <div className="mt-2 text-xs break-all text-muted-foreground">
                {t("对端公钥指纹")}：{pending.hostKey}
              </div>
            </div>
            {error ? (
              <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {t(error.message)}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("取消")}
              </Button>
              <Button type="button" disabled={busy} onClick={() => void confirmBinding()}>
                {busy ? t("确认中…") : t("确认并信任此设备")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="space-y-3">
            <label className="block text-xs text-muted-foreground">
              {t("控制码（显示在对方 Airhand 托盘菜单里）")}
              <Input
                className="mt-1 font-mono tracking-widest"
                inputMode="numeric"
                maxLength={7}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123 456"
                autoFocus
              />
            </label>
            {rememberedCode && code.replace(/\D/g, "") === rememberedCode ? (
              <p className="-mt-1 text-[11px] text-muted-foreground">
                {t("已带入上次使用的控制码，可直接连接")}
              </p>
            ) : null}
            <label className="block text-xs text-muted-foreground">
              {t("配对码（仅首次连接或对端重新安装时填写）")}
              <Input
                className="mt-1 font-mono tracking-widest"
                inputMode="numeric"
                maxLength={6}
                value={pairing}
                onChange={(e) => setPairing(e.target.value)}
                placeholder={needPairing ? t("需要配对码") : t("可留空")}
              />
            </label>
            {error ? (
              <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {t(error.message)}
              </p>
            ) : null}
            {keyChanged ? (
              <Button type="button" variant="outline" onClick={() => void resetTrust()}>
                {t("重置此设备的身份信任，重新配对")}
              </Button>
            ) : null}
            <div className="flex items-start justify-between gap-3 rounded-md bg-muted/50 px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs text-foreground">{t("同步剪贴板（文本与文件双向复制粘贴）")}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {clipboardSync
                    ? t("粘贴时由对端剪贴板出内容，本机复制的东西可直接在对端粘贴")
                    : t("关闭后粘贴仍在本机处理，对端剪贴板收不到任何内容")}
                </div>
              </div>
              <Switch
                checked={clipboardSync}
                onCheckedChange={setClipboardSync}
                aria-label={t("剪贴板同步")}
                className="mt-1"
              />
            </div>
            <div className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {status?.sidecar.state === "ready"
                ? t("远程控制服务已就绪")
                : status
                  ? fmt("远程控制服务状态：{0}", status.sidecar.state)
                  : t("正在检查远程控制服务…")}
            </div>
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
              <span className="break-all">{fmt("中转：{0}", status?.config.relay || "")}</span>
              <span>{status?.config.official ? t("（官方默认）") : t("（自定义）")}</span>
              <span className="flex-1" />
              <Button type="button" size="xs" variant="ghost" onClick={() => setEditingConfig(true)}>
                {t("自定义中继…")}
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("取消")}
              </Button>
              <Button type="button" disabled={busy || !code.trim()} onClick={() => void connect()}>
                {busy ? t("连接中…") : t("连接")}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
