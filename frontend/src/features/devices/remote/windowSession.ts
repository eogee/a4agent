// 远程桌面独立窗口的会话交接：主窗口把已建立的会话写进 localStorage，
// 新窗口凭设备名读取；令牌 6 小时有效，关闭后由主窗口下次连接覆盖。
import type { RemoteConnectResult } from "./apiTypes";

export interface RemoteWindowSession {
  device: string;
  uiUrl: string;
  role: "viewer" | "controller";
  sessionId: string;
  sid: number;
  officialRelay: boolean;
  /** 剪贴板同步模式：browser=sidecar 侧剪贴板组件初始化失败，工作区的同步开关须禁用 */
  clipboardMode?: "desktop" | "browser";
}

function keyOf(device: string): string {
  return `a4agent.remote.${device}`;
}

export function saveRemoteWindowSession(session: RemoteWindowSession): void {
  try {
    localStorage.setItem(keyOf(session.device), JSON.stringify({ ...session, savedAt: Date.now() }));
  } catch {
    // 隐私模式等写不进去：窗口打开后凭 404 提示重连
  }
}

export function loadRemoteWindowSession(device: string): RemoteWindowSession | null {
  try {
    const raw = localStorage.getItem(keyOf(device));
    if (!raw) return null;
    const doc = JSON.parse(raw) as RemoteWindowSession;
    return doc?.uiUrl ? doc : null;
  } catch {
    return null;
  }
}

export function clearRemoteWindowSession(device: string): void {
  try {
    localStorage.removeItem(keyOf(device));
  } catch {
    // 忽略
  }
}

/** 打开独立的远程桌面窗口：桌面壳走原生桥，浏览器走 window.open（被拦截时当前页打开）。 */
export async function openRemoteWindow(session: RemoteWindowSession): Promise<boolean> {
  saveRemoteWindowSession(session);
  const url = `${location.origin}/?remote=${encodeURIComponent(session.device)}`;
  const api = (
    window as unknown as {
      pywebview?: { api?: { open_remote_window?: (url: string) => Promise<{ ok?: boolean }> } };
    }
  ).pywebview?.api;
  if (api?.open_remote_window) {
    try {
      const result = await api.open_remote_window(url);
      return Boolean(result?.ok);
    } catch {
      return false;
    }
  }
  const win = window.open(
    url,
    "_blank",
    `width=${Math.round(screen.availWidth * 0.95)},height=${Math.round(screen.availHeight * 0.95)}`,
  );
  if (!win) {
    location.assign(url);
  }
  return true;
}

/** 窗口关闭：桌面壳的子窗口走原生桥，浏览器直接 window.close()。 */
export function closeRemoteWindow(): void {
  const api = (
    window as unknown as { pywebview?: { api?: { close_window?: () => Promise<unknown> } } }
  ).pywebview?.api;
  if (api?.close_window) {
    void api.close_window();
    return;
  }
  window.close();
}
