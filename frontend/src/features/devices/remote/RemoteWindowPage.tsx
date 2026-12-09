// 远程桌面独立窗口页面：从主窗口交接的会话启动工作区，整页就是一个远程会话。
import { useState } from "react";

import { useI18n } from "@/i18n";

import type { DeviceEntry } from "../types";
import type { RemoteConnectResult } from "./apiTypes";
import { RemoteDesktopView } from "./RemoteDesktopView";
import { clearRemoteWindowSession, closeRemoteWindow, loadRemoteWindowSession } from "./windowSession";

export function RemoteWindowPage({ deviceName }: { deviceName: string }) {
  const { t } = useI18n();
  const [session] = useState(() => loadRemoteWindowSession(deviceName));

  if (!session) {
    return (
      <div className="flex h-[100dvh] w-screen items-center justify-center bg-background text-sm text-muted-foreground">
        {t("远程会话已失效，请回到主窗口重新连接")}
      </div>
    );
  }

  const device = { name: deviceName } as DeviceEntry;
  const connectResult: RemoteConnectResult = {
    sid: session.sid,
    hostKey: "",
    safety: "",
    path: "relay",
    bindingRequired: false,
    bound: true,
    uiToken: "",
    uiUrl: session.uiUrl,
    role: session.role,
    sessionId: session.sessionId,
    officialRelay: session.officialRelay,
    clipboardMode: session.clipboardMode,
  };

  return (
    <RemoteDesktopView
      device={device}
      session={connectResult}
      onExit={() => {
        clearRemoteWindowSession(deviceName);
        closeRemoteWindow();
      }}
    />
  );
}
