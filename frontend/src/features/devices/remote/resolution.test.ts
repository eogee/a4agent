import { describe, expect, it } from "vitest";

import {
  MAX_SHORT_1080,
  MAX_SHORT_NATIVE,
  qualityChanged,
  resolveCodec,
  resolveMaxShort,
  type QualityTarget,
} from "./resolution";

const base: QualityTarget = {
  sid: 1,
  fps: 60,
  bitrateKbps: 14000,
  maxShort: MAX_SHORT_1080,
  codec: "h264",
};

describe("resolution auto mode", () => {
  it("sends native resolution only on a direct path", () => {
    expect(resolveMaxShort("auto", true)).toBe(MAX_SHORT_NATIVE);
    expect(resolveMaxShort("auto", false)).toBe(MAX_SHORT_1080);
  });

  it("falls back to 1080p without stats", () => {
    expect(resolveMaxShort("auto", null)).toBe(MAX_SHORT_1080);
    expect(resolveMaxShort("auto", undefined)).toBe(MAX_SHORT_1080);
  });

  it("keeps the manual choice regardless of the path", () => {
    expect(resolveMaxShort("1080", true)).toBe(MAX_SHORT_1080);
    expect(resolveMaxShort("1080", false)).toBe(MAX_SHORT_1080);
    expect(resolveMaxShort("native", false)).toBe(MAX_SHORT_NATIVE);
    expect(resolveMaxShort("native", true)).toBe(MAX_SHORT_NATIVE);
  });
});

describe("codec target", () => {
  it("keeps the existing behavior on auto: always h264", () => {
    expect(resolveCodec("auto")).toBe("h264");
  });

  it("maps the three manual choices one to one", () => {
    expect(resolveCodec("h264")).toBe("h264");
    expect(resolveCodec("h265")).toBe("h265");
    expect(resolveCodec("h264_444")).toBe("h264_444");
  });
});

describe("quality resend guard", () => {
  it("sends on the first ready and after a reconnect", () => {
    expect(qualityChanged(null, base)).toBe(true);
    // 重连（sid 变化）即使参数相同也要补发一次
    expect(qualityChanged(base, { ...base, sid: 2 })).toBe(true);
  });

  it("stays quiet while stats repeats the same target", () => {
    expect(qualityChanged(base, { ...base })).toBe(false);
  });

  it("sends again when a field changes", () => {
    expect(qualityChanged(base, { ...base, fps: 30 })).toBe(true);
    expect(qualityChanged(base, { ...base, bitrateKbps: 8000 })).toBe(true);
    expect(qualityChanged(base, { ...base, maxShort: MAX_SHORT_NATIVE })).toBe(true);
  });

  it("sends again when only the codec changes", () => {
    expect(qualityChanged(base, { ...base, codec: "h265" })).toBe(true);
    expect(qualityChanged(base, { ...base, codec: "h264_444" })).toBe(true);
    // 从手动档回到自动档（实际解析值仍是 h264）也要下发一次
    expect(qualityChanged({ ...base, codec: "h265" }, base)).toBe(true);
    expect(qualityChanged(base, { ...base, codec: "h264" })).toBe(false);
  });
});
