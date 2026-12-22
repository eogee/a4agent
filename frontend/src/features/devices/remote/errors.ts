// 跨网远控的错误码 → 用户可读文案（中文原文；英文由 i18n 字典翻译）。
// 与后端契约 V0.1 §5 及补充码对齐。

const MESSAGES: Record<string, string> = {
  RELAY_NOT_CONFIGURED: "尚未配置 Airhand 中转服务器",
  RELAY_UNREACHABLE: "中转服务器不可达",
  SIDECAR_UNAVAILABLE: "远程控制服务未运行",
  PROTOCOL_MISMATCH: "远程控制服务或对端版本不兼容",
  PAIRING_REQUIRED: "需要配对码（显示在对方 Airhand 托盘菜单里）",
  PAIRING_FAILED: "配对码错误或配对已暂停",
  HOST_KEY_CHANGED: "对端身份已变化（重装或换钥），需要重新确认",
  CODE_NOT_FOUND: "控制码不存在或对方不在线",
  RATE_LIMITED: "尝试过于频繁，请稍后再试",
  HOST_BUSY: "对方的远程会话数已满",
  HOST_OFFLINE: "对方暂时不在线",
  SESSION_NOT_FOUND: "会话不存在或已结束",
  SESSION_ENDED: "会话已被对方结束",
  INPUT_LEASE_TAKEN: "输入控制权不在当前主体",
  DIRECT_REQUIRED: "文件传输仅支持打洞直连：直连未建立",
  DIRECT_LOST: "直连已断开，本会话文件传输失效（重连后重试/续传）",
  RESULT_UNKNOWN: "结果未知，可按请求编号再查询",
  OP_NOT_ALLOWED: "该操作未获授权",
  PAYLOAD_TOO_LARGE: "载荷超过通道上限",
  UNAUTHORIZED: "本地服务鉴权失败",
  BAD_ARGS: "参数不完整",
  INTERNAL: "远程控制内部错误",
  NOT_FOUND: "设备不存在",
};

export function remoteErrorText(code: string | undefined, fallback?: string): string {
  if (code && MESSAGES[code]) return MESSAGES[code];
  return fallback || "远程控制出错";
}
