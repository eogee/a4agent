// 跨网远控的连接入口：中转配置、控制码与配对码、身份绑定确认（DD-4）。
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import { apiGet, apiSend, ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/errors";

import type { DeviceEntry } from "../types";
import type { RemoteConfigView, RemoteConnectResult, RemoteStatusView } from "./apiTypes";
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
  const [pairing, setPairing] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [pending, setPending] = useState<RemoteConnectResult | null>(null);
  const [relay, setRelay] = useState("");
  const [relayPin, setRelayPin] = useState("");
  const [configBusy, setConfigBusy] = useState(false);

  const load = useCallback(() => {
    apiGet<RemoteStatusView>(`/devices/${encodeURIComponent(device.name)}/remote/status`)
      .then((data) => {
        setStatus(data);
        setRelay(data.config.relay || "");
        setRelayPin(data.config.relayPin || "");
      })
      .catch(() => setStatus(null));
  }, [device.name]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPending(null);
    setCode("");
    setPairing("");
    load();
  }, [open, load]);

  const saveConfig = async () => {
    setConfigBusy(true);
    setError(null);
    try {
      const cfg = await apiSend<RemoteConfigView>("/devices/remote/config", "PUT", {
        relay,
        relayPin,
      });
      setStatus((s) =>
        s
          ? { ...s, config: { relay: cfg.relay, relayPin: cfg.relayPin, configured: Boolean(cfg.relay) } }
          : s,
      );
      load();
    } catch (e) {
      setError({ code: errorCode(e), message: errorMessage(e, fmt) });
    } finally {
      setConfigBusy(false);
    }
  };

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await apiSend<RemoteConnectResult>(
        `/devices/${encodeURIComponent(device.name)}/remote/connect`,
        "POST",
        { code: code.trim(), pairing: pairing.trim() || undefined },
      );
      if (result.bindingRequired) {
        setPending(result);
      } else {
        onConnected(result);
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
      onConnected(pending);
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
  const needPairing = error?.code === "PAIRING_REQUIRED";
  const keyChanged = error?.code === "HOST_KEY_CHANGED";

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{fmt("远程桌面 · {0}", device.name)}</DialogTitle>
          <DialogDescription>
            {t("经 Airhand 加密会话连接对方的控制码；画面与键鼠在本机浏览器内直连处理")}
          </DialogDescription>
        </DialogHeader>

        {!configured ? (
          <div className="space-y-3">
            <p className="rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">
              {t("尚未配置 Airhand 中转服务器：本轮只允许本机回环中转做实验，正式中继待负责人指定")}
            </p>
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
              <Button type="button" variant="outline" onClick={onClose}>
                {t("取消")}
              </Button>
              <Button type="button" disabled={configBusy || !relay.trim()} onClick={() => void saveConfig()}>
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
            <div className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {status?.sidecar.state === "ready"
                ? t("远程控制服务已就绪")
                : status
                  ? fmt("远程控制服务状态：{0}", status.sidecar.state)
                  : t("正在检查远程控制服务…")}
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
