import { describe, expect, it } from "vitest";
import {
  breakingChangesFor,
  compareVersion,
  formatBytes,
  parseVersion,
} from "./logic";

describe("update logic", () => {
  it("版本解析与比较按三段数字", () => {
    expect(parseVersion("0.5.1")).toEqual([0, 5, 1]);
    expect(parseVersion("v0.5")).toEqual([0, 5, 0]);
    expect(parseVersion("bad")).toEqual([0, 0, 0]);
    expect(compareVersion([0, 5, 0], [0, 5, 1])).toBe(-1);
    expect(compareVersion([0, 5, 1], [0, 5, 1])).toBe(0);
  });

  it("破坏性变更按 affectedBelow（含）与 landedIn 判定", () => {
    expect(breakingChangesFor("0.5.0", "0.5.1")).toHaveLength(1);
    expect(breakingChangesFor("0.5.1", "0.5.2")).toHaveLength(0);
    expect(breakingChangesFor("0.4.9", "0.5.0")).toHaveLength(0);
  });

  it("字节格式化与旧实现口径一致", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10 MB");
  });
});
