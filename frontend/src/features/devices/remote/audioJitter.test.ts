import { describe, expect, it } from "vitest";

import { JitterBuffer } from "./audioJitter";

const RATE = 48000;
const FRAME = 960; // 20 ms

function plane(frames = FRAME, value = 0.5): Float32Array {
  const p = new Float32Array(frames);
  p.fill(value);
  return p;
}

function buffer(): JitterBuffer {
  return new JitterBuffer(RATE, RATE, 1);
}

/** 连推 n 包；hostUs 每包 +20 ms，到达时刻同样每包 +20 ms（晚到量为 0） */
function pushPackets(jb: JitterBuffer, n: number, start = false, hostUs0 = 1_000_000) {
  for (let i = 0; i < n; i++) {
    jb.push([plane()], start && i === 0, hostUs0 + i * 20_000, 100 + i * 20);
  }
}

describe("JitterBuffer", () => {
  it("keeps output silent until the target delay is buffered", () => {
    const jb = buffer();
    const out = [new Float32Array(480)];
    jb.pull(out, 480);
    expect(Array.from(out[0]).every((v) => v === 0)).toBe(true);
    expect(jb.clock()).toBeNull();

    pushPackets(jb, 4); // 80 ms > 初始目标 60 ms
    jb.pull(out, 480);
    // 渐入结束之后是原始波形
    expect(out[0][300]).toBeCloseTo(0.5, 3);
    expect(jb.stats().bufferedMs).toBeGreaterThan(30);

    const clock = jb.clock();
    expect(clock).not.toBeNull();
    if (clock) {
      // 正在播放的是被控端约 1.01 s 处采集的声音
      expect(clock.hostUs).toBeGreaterThan(1_008_000);
      expect(clock.hostUs).toBeLessThan(1_014_000);
      expect(clock.appliedMs).toBe(0);
    }
  });

  it("skips ahead when the buffer runs far past the target", () => {
    const jb = buffer();
    pushPackets(jb, 20); // 400 ms，远超目标 + 150 ms
    const out = [new Float32Array(480)];
    jb.pull(out, 480);
    expect(jb.skips).toBe(1);
    // 跳到目标位置后继续播放，缓冲剩约 60 ms
    expect(jb.stats().bufferedMs).toBeLessThan(80);
    expect(out[0][300]).toBeCloseTo(0.5, 3);
  });

  it("raises the target when a mid-playback packet is not a fresh start", () => {
    const jb = buffer();
    pushPackets(jb, 4);
    const out = [new Float32Array(1920)];
    jb.pull(out, 1920);
    jb.pull(out, 1920); // 断粮
    expect(jb.underruns).toBe(0);
    expect(jb.stats().targetMs).toBeCloseTo(60, 0);

    // 断粮之后的包不是"静音后第一包"：网络抖动，目标延迟 +20 ms
    jb.push([plane()], false, 2_000_000, 500);
    expect(jb.underruns).toBe(1);
    expect(jb.stats().targetMs).toBeCloseTo(80, 0);
  });

  it("does not punish a genuine pause (start packet after starving)", () => {
    const jb = buffer();
    pushPackets(jb, 4);
    const out = [new Float32Array(1920)];
    jb.pull(out, 1920);
    jb.pull(out, 1920); // 断粮
    jb.push([plane()], false, 2_000_000, 500); // 抖动：目标 +20
    // 再攒够、再放空一次
    pushPackets(jb, 6, false, 2_040_000);
    let guard = 0;
    while (jb.stats().bufferedMs > 1 && guard++ < 100) jb.pull(out, 1920);
    const targetBefore = jb.stats().targetMs;
    const underrunsBefore = jb.underruns;
    // 对方只是没声音了：不加大目标
    jb.push([plane()], true, 3_000_000, 900);
    expect(jb.underruns).toBe(underrunsBefore);
    expect(jb.stats().targetMs).toBeCloseTo(targetBefore, 5);
  });

  it("applies the extra delay (A/V sync) by fading out and rebuffering", () => {
    const jb = buffer();
    pushPackets(jb, 4);
    const out = [new Float32Array(480)];
    jb.pull(out, 480);
    expect(jb.clock()).not.toBeNull();

    jb.setExtraMs(100); // 一次加大超过 60 ms：当前块淡出后停顿补齐
    expect(jb.clock()).toBeNull();
    jb.pull(out, 480);
    expect(jb.stats().extraMs).toBeCloseTo(100, 0);

    pushPackets(jb, 8, false, 1_200_000);
    jb.pull(out, 480);
    const clock = jb.clock();
    expect(clock).not.toBeNull();
    if (clock) expect(clock.appliedMs).toBeCloseTo(100, 0);
  });

  it("resets the stream state but keeps the counters", () => {
    const jb = buffer();
    pushPackets(jb, 4);
    const out = [new Float32Array(480)];
    jb.pull(out, 480);
    expect(jb.stats().bufferedMs).toBeGreaterThan(0);

    jb.reset();
    expect(jb.stats().bufferedMs).toBe(0);
    expect(jb.stats().targetMs).toBeCloseTo(60, 0);
    expect(jb.clock()).toBeNull();
  });
});
