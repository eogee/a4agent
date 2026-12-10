import { describe, expect, it } from "vitest";

import { AvSync, DISPLAY_MS, MAX_VIDEO_DELAY_MS } from "./avSync";

/** 被控端时钟：1_000_000 µs = 1000 ms */
const HOST_US = 1_000_000;
const HOST_MS = HOST_US / 1000;

function videoAt(sync: AvSync, arrivalMs: number, hostMs: number, decodeMs = 0): number {
  return sync.onVideo(hostMs * 1000, arrivalMs, decodeMs);
}

describe("AvSync", () => {
  it("shows frames immediately while disabled", () => {
    const sync = new AvSync();
    sync.onAudioClock(HOST_US, 5000, 0);
    expect(videoAt(sync, 5000, HOST_MS, 2)).toBe(5000);
    expect(sync.update(5000)).toBeNull();
  });

  it("delays a frame until the audio of the same capture instant is heard", () => {
    const sync = new AvSync();
    sync.enabled = true;
    // 采集后约 4.08 s 才听到（含两台电脑的时钟差）：画面按"采集时刻 + 声音偏移"推迟
    sync.onAudioClock(HOST_US, HOST_MS + 4080, 0);
    const due = videoAt(sync, 5000, HOST_MS, 2);
    expect(due).toBeCloseTo(HOST_MS + 4080 - 2 - DISPLAY_MS, 6);
    // 不少于到达时刻
    expect(due).toBeGreaterThanOrEqual(5000);
  });

  it("caps the video delay when the audio offset is abnormal", () => {
    const sync = new AvSync();
    sync.enabled = true;
    sync.onAudioClock(HOST_US, 5000 + 2000, 0);
    expect(videoAt(sync, 5000, HOST_MS, 0)).toBe(5000 + MAX_VIDEO_DELAY_MS);
  });

  it("raises and lowers the extra audio delay from the video offset", () => {
    const sync = new AvSync();
    sync.enabled = true;
    // 声音偏移 20 ms
    sync.onAudioClock(HOST_US, HOST_MS + 20, 0);
    // 画面持续比声音慢：偏移 58 ms（90 分位），声音该多等
    for (let i = 0; i < 12; i++) {
      const host = HOST_MS + i * 20;
      sync.onVideo(host * 1000, host + 50, 0);
    }
    expect(sync.update(5000)).toBe(43);

    // 画面追上来（偏移 25 ms）：声音少等
    for (let i = 0; i < 12; i++) {
      const host = HOST_MS + 4000 + i * 20;
      sync.onVideo(host * 1000, host + 17, 0);
    }
    expect(sync.update(7000)).toBe(10);
  });

  it("reports the skew between sound and picture", () => {
    const sync = new AvSync();
    sync.enabled = true;
    sync.onAudioClock(HOST_US, HOST_MS + 20, 0);
    for (let i = 0; i < 10; i++) {
      const host = HOST_MS + i * 20;
      sync.onVideo(host * 1000, host + 17, 0);
    }
    const stats = sync.stats();
    expect(stats.skewMs).toBeCloseTo(20 - 25, 6);
    expect(stats.extraMs).toBe(0);
    expect(stats.videoDelayMs).toBe(0);
  });

  it("forgets the measurements on reset", () => {
    const sync = new AvSync();
    sync.enabled = true;
    sync.onAudioClock(HOST_US, HOST_MS + 20, 0);
    sync.onVideo(HOST_US, HOST_MS + 17, 0);
    expect(sync.stats().skewMs).not.toBeNull();
    sync.reset();
    expect(sync.stats().skewMs).toBeNull();
  });
});
