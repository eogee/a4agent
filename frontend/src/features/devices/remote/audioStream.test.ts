import { describe, expect, it } from "vitest";

import { AUDIO_FRAME_SAMPLES, alignedHostUs, AudioStream, InflightQueue, opusSupported, SAMPLE_RATE } from "./audioStream";

describe("AudioStream inflight pairing", () => {
  it("pairs decoded outputs with the pushed packets in order (FIFO)", () => {
    // 不用解码输出自带的时间戳：谁能出结果、按什么顺序出，都以 push 的顺序为准
    const q = new InflightQueue();
    q.push({ hostUs: 1_000_000, start: true });
    q.push({ hostUs: 1_020_000, start: false });
    q.push({ hostUs: 1_040_000, start: false });
    expect(q.size).toBe(3);
    expect(q.shift()).toEqual({ hostUs: 1_000_000, start: true });
    expect(q.shift()).toEqual({ hostUs: 1_020_000, start: false });
    expect(q.size).toBe(1);
    q.clear();
    expect(q.shift()).toBeUndefined();
  });

  it("moves the capture time past the encoder lookahead swallowed by a fresh decoder", () => {
    // 满帧：采集时间不动
    expect(alignedHostUs(5_000_000, AUDIO_FRAME_SAMPLES)).toBe(5_000_000);
    expect(alignedHostUs(5_000_000, AUDIO_FRAME_SAMPLES + 10)).toBe(5_000_000);
    // 短帧（新解码器丢了开头的一段）：按丢掉的采样数往后再算
    const n = AUDIO_FRAME_SAMPLES - 312; // Opus 前瞻
    const expected = 5_000_000 + (312 / SAMPLE_RATE) * 1e6;
    expect(alignedHostUs(5_000_000, n)).toBeCloseTo(expected, 6);
  });
});

describe("AudioStream", () => {
  it("drops packets while not playing (no decoder is created)", () => {
    const stream = new AudioStream();
    expect(() => stream.push(true, 1_000_000, new Uint8Array([1, 2, 3]))).not.toThrow();
    stream.reset();
    stream.setPort(null);
  });

  it("reports Opus as unsupported where WebCodecs is missing", async () => {
    // vitest 的 node 环境没有 AudioDecoder：探测必须给出 false 而不是抛错
    expect(typeof AudioDecoder).toBe("undefined");
    await expect(opusSupported()).resolves.toBe(false);
  });
});
