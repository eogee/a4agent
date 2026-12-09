// 跨网远控（Airhand 共享通道）的接口视图类型，与后端 /devices/{name}/remote/* 对齐。

export interface AirhandBinding {
  hostKey: string;
  boundAt: number;
  relayServer: string;
  /** 最近一次成功连接的控制码（6 位数字，中继路由用，非授权凭证） */
  lastCode?: string;
}

export interface RemoteConfigView {
  relay: string;
  relayPin: string;
  official?: boolean;
  hasDefault?: boolean;
  defaultRelay?: string;
  defaultPin?: string;
}

export interface RemoteSessionView {
  sid: number;
  deviceId: string;
  path: string;
  state: string;
}

export interface RemoteHistoryView {
  sid: number;
  startedAt: number;
  endedAt: number | null;
  path: string;
  lastError: string;
}

export interface RemoteStatusView {
  config: {
    relay: string;
    relayPin: string;
    configured: boolean;
    official?: boolean;
    hasDefault?: boolean;
    defaultRelay?: string;
    defaultPin?: string;
  };
  sidecar: {
    state: string;
    protocolVersion?: number;
    lastError?: { code: string; message: string } | null;
    process?: { pid: number | null; port: number | null } | null;
    logTail?: string[];
  };
  sessions: RemoteSessionView[];
  deviceId: string;
  binding: Partial<AirhandBinding>;
  history: RemoteHistoryView[];
}

/** 连接请求体（POST /devices/{name}/remote/connect）。 */
export interface RemoteConnectInput {
  code: string;
  pairing?: string;
  settings?: { width: number; height: number; fps: number; bitrateKbps: number };
  /**
   * 剪贴板同步（缺省 true，决策 D1）：开启后粘贴按键转发给对端、由对端剪贴板出文本；
   * 关闭则维持 0.8.5 的本地文本注入路径（决策 D2）。
   */
  clipboardSync?: boolean;
}

export interface RemoteConnectResult {
  sid: number;
  hostKey: string;
  safety: string;
  path: string;
  bindingRequired: boolean;
  bound: boolean;
  uiToken: string;
  uiUrl: string;
  role: "viewer" | "controller";
  /** 控制权租约附带的会话号（自动接管后由后端生成） */
  sessionId?: string;
  /** true=官方默认中继：只承载信令，数据面未直连时会话会被前端中止 */
  officialRelay?: boolean;
  /** desktop=sidecar 内剪贴板同步已启用；browser=本机剪贴板组件初始化失败的回退态（开关须禁用） */
  clipboardMode?: "desktop" | "browser";
}

/** 会话内切换剪贴板同步（POST /devices/{name}/remote/clipboard）。 */
export interface RemoteClipboardState {
  ok: boolean;
  enabled: boolean;
}

export interface RemoteLease {
  sid: number;
  holder: "none" | "human" | "agent";
  sessionId: string;
  expiresAt: number;
  preempted: boolean;
}

export interface RemoteTakeoverResult {
  lease: RemoteLease;
  sessionId: string;
  role: "controller";
  uiToken: string;
  uiUrl: string;
}

export interface RemoteStats {
  fps: number;
  kbps: number;
  rttMs?: number | null;
  jitterMs?: number | null;
  stallPct?: number;
  width: number;
  height: number;
  frames: number;
  direct: boolean;
}

export interface RemoteDisplay {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}
