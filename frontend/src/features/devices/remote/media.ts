// 远程桌面的纯逻辑：媒体包头解析、Annex-B SPS、显示几何与输入映射。
// 媒体包格式见 Airhand crates/airhand-proto/src/media.rs（24 字节头 + 可选扩展 + 码流）。

export interface VideoPacket {
  kind: 1;
  key: boolean;
  codec: string; // h264 / h265 / av1 / 未知编号
  stream: number;
  seq: number;
  width: number;
  height: number;
  captureUs: number;
  payload: Uint8Array;
}

export interface CursorPacket {
  kind: 2;
  visible: boolean;
  inFrame: boolean;
  hasShape: boolean;
  cachedShape: boolean;
  slot: number;
  width: number;
  height: number;
  hotX: number;
  hotY: number;
  rgba?: Uint8Array;
}

/** 远端光标的界面状态：形状图片来自槽位缓存，位置由控制端本地绘制（DOM 光标层） */
export interface RemoteCursor {
  /** 远端光标可见；false 时收起自绘光标、还原本机光标（如游戏隐藏了光标） */
  visible: boolean;
  /** 当前形状的 PNG data URL；还没收到任何形状时为 null */
  url: string | null;
  width: number;
  height: number;
  hotX: number;
  hotY: number;
}

/** 一个槽位里的光标形状（由带图像的包生成） */
export interface CursorShape {
  url: string;
  width: number;
  height: number;
  hotX: number;
  hotY: number;
}

/**
 * 把一条光标包并入光标状态。
 * 只认 visible：被控端报"画在画面里"（inFrame，软件光标）时不再收起本地光标——
 * 视频里的光标滞后一个往返，按它瞄准会偏；本地自绘光标看到的位置就是注入落点。
 * 形状与热点取自槽位缓存（cachedShape 包只带槽位不带图像）。
 */
export function resolveCursor(prev: RemoteCursor, packet: CursorPacket, shape: CursorShape | null): RemoteCursor {
  const next: RemoteCursor = {
    visible: packet.visible,
    url: shape?.url ?? prev.url,
    width: shape?.width ?? prev.width,
    height: shape?.height ?? prev.height,
    hotX: shape?.hotX ?? prev.hotX,
    hotY: shape?.hotY ?? prev.hotY,
  };
  const same =
    next.visible === prev.visible &&
    next.url === prev.url &&
    next.width === prev.width &&
    next.height === prev.height &&
    next.hotX === prev.hotX &&
    next.hotY === prev.hotY;
  return same ? prev : next;
}

/** 声音包（kind 3）：头与画面同布局，负载是一个 Opus 包（见 media.rs 的 AudioHeader） */
export interface AudioPacket {
  kind: 3;
  seq: number;
  /** 静音之后（或刚开始收听时）的第一包 */
  start: boolean;
  /** 解码后第一个采样的采集时间（微秒，被控端时钟，已扣 Opus 前瞻） */
  captureUs: number;
  payload: Uint8Array;
}

export type MediaPacket = VideoPacket | CursorPacket | AudioPacket;

// 3 = h264_444（H.264 High 4:4:4 软件编码）：码流仍是 Annex-B H.264，
// 解码走既有 h264 路径（SPS 现算 avc1.F4...），解码器能力由 VideoPlayer 配置探测处理。
const CODECS: Record<number, string> = { 0: "h264", 1: "h265", 2: "av1", 3: "h264" };

/** 解析一个媒体包（交到界面的格式：头 + 负载，无长度前缀）。无效返回 null。 */
export function parseMediaPacket(packet: Uint8Array): MediaPacket | null {
  if (packet.length < 24) return null;
  const headerLen = packet[3];
  if (headerLen < 24 || headerLen > packet.length) return null;
  const kind = packet[0];
  const flags = packet[1];
  const payload = packet.subarray(headerLen);
  const u32 = (i: number) => packet[i] | (packet[i + 1] << 8) | (packet[i + 2] << 16) | (packet[i + 3] << 24);
  const u16 = (i: number) => packet[i] | (packet[i + 1] << 8);
  const u64 = (i: number) =>
    u32(i) + u32(i + 4) * 0x100000000;
  if (kind === 1) {
    return {
      kind: 1,
      key: (flags & 1) !== 0,
      codec: CODECS[packet[2]] ?? `codec-${packet[2]}`,
      stream: packet[12],
      seq: u32(4) >>> 0,
      width: u16(8),
      height: u16(10),
      captureUs: u64(16),
      payload,
    };
  }
  if (kind === 2) {
    const hasShape = (flags & 2) !== 0;
    return {
      kind: 2,
      visible: (flags & 1) !== 0,
      inFrame: (flags & 8) !== 0,
      hasShape,
      cachedShape: (flags & 4) !== 0,
      slot: packet[2],
      width: u16(8),
      height: u16(10),
      hotX: u16(12),
      hotY: u16(14),
      rgba: hasShape ? payload : undefined,
    };
  }
  if (kind === 3) {
    return {
      kind: 3,
      seq: u32(4) >>> 0,
      start: (flags & 1) !== 0,
      captureUs: u64(16),
      payload,
    };
  }
  return null;
}

/** 在 Annex-B 里找第一个 NAL（needle 判定 NAL 头），返回 NAL 本体（含头字节） */
export function findNal(data: Uint8Array, test: (header: number) => boolean): Uint8Array | null {
  for (let i = 0; i + 3 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      const header = data[i + 3];
      if (test(header)) return data.subarray(i + 3);
      i += 2;
    }
  }
  return null;
}

/** WebCodecs 的 codec 字符串：H.264 从 SPS 读 profile/constraint/level，其余用够高的固定档 */
export function codecString(codec: string, keyframe: Uint8Array): string | null {
  const hex2 = (v: number) => v.toString(16).padStart(2, "0");
  switch (codec) {
    case "h264": {
      const sps = findNal(keyframe, (h) => (h & 0x1f) === 7);
      if (sps && sps.length >= 4) {
        return `avc1.${hex2(sps[1])}${hex2(sps[2])}${hex2(sps[3])}`;
      }
      return "avc1.640033";
    }
    case "h265":
      return "hvc1.1.6.L153.B0";
    case "av1":
      return "av01.0.13M.08";
    default:
      return null;
  }
}

export interface Rect {
  width: number;
  height: number;
}

/** 指针位置换算成归一化坐标（0..1，相对显示区域） */
export function normalizePoint(clientX: number, clientY: number, rect: Rect, origin: { x: number; y: number }): { x: number; y: number } {
  const x = (clientX - origin.x) / Math.max(1, rect.width);
  const y = (clientY - origin.y) / Math.max(1, rect.height);
  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
  };
}

/** 鼠标按键编号 → Airhand 的按钮名 */
export function buttonName(button: number): string | null {
  switch (button) {
    case 0:
      return "left";
    case 1:
      return "middle";
    case 2:
      return "right";
    case 3:
      return "back";
    case 4:
      return "forward";
    default:
      return null;
  }
}
