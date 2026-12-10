import { describe, expect, it } from "vitest";

import { buttonName, codecString, findNal, normalizePoint, parseMediaPacket } from "./media";

function videoPacket(overrides: Partial<{ key: boolean; codec: number; stream: number; seq: number; width: number; height: number; payload: number[] }> = {}) {
  const headerLen = 24;
  const payload = overrides.payload ?? [1, 2, 3];
  const bytes = new Uint8Array(headerLen + payload.length);
  bytes[0] = 1;
  bytes[1] = overrides.key === false ? 0 : 1;
  bytes[2] = overrides.codec ?? 0;
  bytes[3] = headerLen;
  const view = new DataView(bytes.buffer);
  view.setUint32(4, overrides.seq ?? 7, true);
  view.setUint16(8, overrides.width ?? 1920, true);
  view.setUint16(10, overrides.height ?? 1080, true);
  bytes[12] = overrides.stream ?? 0;
  bytes.set(payload, headerLen);
  return bytes;
}

describe("parseMediaPacket", () => {
  it("parses a video header", () => {
    const p = parseMediaPacket(videoPacket());
    expect(p && p.kind === 1).toBe(true);
    if (p && p.kind === 1) {
      expect(p.key).toBe(true);
      expect(p.codec).toBe("h264");
      expect(p.seq).toBe(7);
      expect(p.width).toBe(1920);
      expect(p.height).toBe(1080);
      expect(Array.from(p.payload)).toEqual([1, 2, 3]);
    }
  });

  it("honours the header length byte and unknown codecs", () => {
    // 头扩展：第 3 字节说明头长，负载从那里开始
    const base = videoPacket({ codec: 9, key: false, payload: [4, 5, 6, 7, 8, 9] });
    const bytes = new Uint8Array(base.length + 6);
    bytes.set(base);
    bytes.copyWithin(30, 24, base.length);
    bytes.fill(0, 24, 30);
    bytes[3] = 30;
    const p = parseMediaPacket(bytes);
    expect(p && p.kind === 1 && !p.key).toBe(true);
    if (p && p.kind === 1) {
      expect(p.codec).toBe("codec-9");
      expect(Array.from(p.payload)).toEqual([4, 5, 6, 7, 8, 9]);
    }
  });

  it("rejects truncated or malformed packets", () => {
    expect(parseMediaPacket(new Uint8Array(10))).toBeNull();
    const bad = videoPacket();
    bad[3] = 200;
    expect(parseMediaPacket(bad)).toBeNull();
    expect(parseMediaPacket(new Uint8Array(32))).toBeNull();
  });

  it("maps the 4:4:4 codec number onto the existing h264 path", () => {
    // 3 = h264_444：码流仍是 Annex-B H.264，按 "h264" 走既有解码路径
    const p = parseMediaPacket(videoPacket({ codec: 3 }));
    expect(p && p.kind === 1 && p.codec).toBe("h264");
  });

  it("parses cursor packets", () => {
    const header = new Uint8Array(24 + 4);
    header[0] = 2;
    header[1] = 0b0011; // visible + new shape
    header[2] = 5;
    header[3] = 24;
    header[8] = 2;
    header[9] = 0;
    header[10] = 1;
    header[11] = 0;
    header[12] = 1;
    header[13] = 0;
    header[14] = 0;
    header[15] = 0;
    header.set([9, 9, 9, 9], 24);
    const p = parseMediaPacket(header);
    expect(p && p.kind === 2).toBe(true);
    if (p && p.kind === 2) {
      expect(p.visible).toBe(true);
      expect(p.hasShape).toBe(true);
      expect(p.slot).toBe(5);
      expect(p.hotX).toBe(1);
      expect(Array.from(p.rgba ?? [])).toEqual([9, 9, 9, 9]);
    }
  });
});

describe("codec strings", () => {
  it("reads profile and level from the SPS", () => {
    const sps = new Uint8Array([0, 0, 1, 0x67, 0x64, 0x00, 0x33, 0xac]);
    expect(codecString("h264", sps)).toBe("avc1.640033");
    expect(codecString("h264", new Uint8Array([1, 2]))).toBe("avc1.640033");
    expect(codecString("h265", new Uint8Array())).toBe("hvc1.1.6.L153.B0");
    expect(codecString("mystery", new Uint8Array())).toBeNull();
    expect(findNal(sps, (h) => (h & 0x1f) === 7)?.[1]).toBe(0x64);
  });
});

describe("geometry and input mapping", () => {
  it("normalizes pointer coordinates and clamps", () => {
    const rect = { width: 800, height: 600 };
    expect(normalizePoint(400, 300, rect, { x: 0, y: 0 })).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizePoint(-50, 900, rect, { x: 0, y: 0 })).toEqual({ x: 0, y: 1 });
  });

  it("maps mouse buttons", () => {
    expect([0, 1, 2, 3, 4].map(buttonName)).toEqual(["left", "middle", "right", "back", "forward"]);
    expect(buttonName(9)).toBeNull();
  });

  it("remaps after the canvas is resized by a display switch", () => {
    // 切换显示器会换流并改写 canvas 尺寸：同一屏幕点必须按当时的 rect 归一化
    const wide = { width: 1920, height: 1080 };
    const square = { width: 1024, height: 1024 };
    expect(normalizePoint(960, 540, wide, { x: 0, y: 0 })).toEqual({ x: 0.5, y: 0.5 });
    expect(normalizePoint(512, 512, square, { x: 0, y: 0 })).toEqual({ x: 0.5, y: 0.5 });
    // rect 原点随画布布局变化（留白/滚动）时同样以传入的 origin 为准
    expect(normalizePoint(112, 1024 + 100, square, { x: 100, y: 1024 })).toEqual({ x: 0.01171875, y: 0.09765625 });
    expect(normalizePoint(100, 1024, square, { x: 100, y: 1024 })).toEqual({ x: 0, y: 0 });
    // 尺寸归零（换流首帧前）不产生 NaN/Infinity
    expect(normalizePoint(10, 10, { width: 0, height: 0 }, { x: 0, y: 0 })).toEqual({ x: 1, y: 1 });
  });
});
