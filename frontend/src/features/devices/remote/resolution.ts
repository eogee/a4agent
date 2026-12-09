// 分辨率档位的纯逻辑：自动档按是否直连决定原画/1080p，手动档本会话固定。

export type ResolutionMode = "auto" | "1080" | "native";

/** 短边上限：0 = 原画（不缩放），1080 = 短边封顶 1080 */
export const MAX_SHORT_NATIVE = 0;
export const MAX_SHORT_1080 = 1080;

/**
 * 有效短边上限。
 * 自动档：直连（P2P）才发原画；中转或无统计按 1080p 控带宽。
 * 手动档：不看直连状态，本会话固定为用户所选。
 */
export function resolveMaxShort(mode: ResolutionMode, direct: boolean | null | undefined): number {
  if (mode === "native") return MAX_SHORT_NATIVE;
  if (mode === "1080") return MAX_SHORT_1080;
  return direct === true ? MAX_SHORT_NATIVE : MAX_SHORT_1080;
}

/** 一次下发的画质目标（sid 用于识别重连后的补发） */
export interface QualityTarget {
  sid: number;
  fps: number;
  bitrateKbps: number;
  maxShort: number;
}

/** 目标是否变化：sid 变化（重连）也算变化，其余字段全等则不下发 */
export function qualityChanged(prev: QualityTarget | null, next: QualityTarget): boolean {
  if (prev === null) return true;
  return (
    prev.sid !== next.sid ||
    prev.fps !== next.fps ||
    prev.bitrateKbps !== next.bitrateKbps ||
    prev.maxShort !== next.maxShort
  );
}
