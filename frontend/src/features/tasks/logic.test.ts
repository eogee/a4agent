import { describe, expect, it } from "vitest";
import {
  countdownSeconds,
  formatCountdown,
  formatDuration,
  isUnderRoot,
  isActiveStatus,
  scheduleConfig,
  scheduleLine,
  timeoutOptions,
} from "./logic";
import type { LoopItem } from "./types";

function loop(overrides: Partial<LoopItem>): LoopItem {
  return {
    id: 1,
    name: "loop",
    tool: "claude",
    tool_label: "Claude",
    task_content: "",
    workdir: "",
    schedule_type: "interval",
    schedule_config: { minutes: 30 },
    timeout_seconds: 600,
    catch_up: false,
    enabled: true,
    model: "",
    status: "active",
    next_run_at: "",
    last_run_at: "",
    running: false,
    last_run: null,
    skills: [],
    ...overrides,
  };
}

describe("task/loop logic", () => {
  it("状态活跃判断与倒计时格式化", () => {
    expect(isActiveStatus("pending")).toBe(true);
    expect(isActiveStatus("running")).toBe(true);
    expect(isActiveStatus("success")).toBe(false);
    expect(formatCountdown(0, "zh")).toBe("即将执行");
    expect(formatCountdown(45, "zh")).toBe("45 秒后");
    expect(formatCountdown(90, "zh")).toBe("2 分后");
    expect(formatCountdown(3660, "zh")).toBe("1 小时 1 分后");
    expect(formatCountdown(90, "en")).toBe("in 2 min");
  });

  it("倒计时按本地 naive 时间计算", () => {
    const now = new Date("2026-11-28T10:00:00").getTime();
    expect(countdownSeconds("2026-11-28 10:01:30", now)).toBe(90);
    expect(countdownSeconds("", now)).toBe(0);
  });

  it("计划描述与超时选项", () => {
    expect(scheduleLine(loop({}), "zh")).toBe("每 30 分钟");
    expect(scheduleLine(loop({ schedule_config: { minutes: 120 } }), "zh")).toBe("每 2 小时");
    expect(scheduleLine(loop({ schedule_type: "daily", schedule_config: { time: "09:00" } }), "en")).toBe(
      "Daily at 09:00",
    );
    expect(
      scheduleLine(
        loop({ schedule_type: "weekly", schedule_config: { weekdays: [1, 3], time: "09:00" } }),
        "zh",
      ),
    ).toBe("每周周一、周三 09:00");
    expect(timeoutOptions(false)).toEqual([300, 600, 1800, 3600]);
    expect(timeoutOptions(true)).toContain(14400);
  });

  it("工作目录归属与计划 config 规范化", () => {
    expect(isUnderRoot("C:\\Work\\Demo\\sub", "c:/work/demo/")).toBe(true);
    expect(isUnderRoot("C:\\Workshop", "C:\\Work")).toBe(false);
    expect(
      scheduleConfig("weekly", {
        intervalMinutes: 30,
        dailyTime: "09:00",
        weeklyDays: [5, 1, 3],
        weeklyTime: "08:30",
        onceAt: "2026-11-28T10:00",
      }),
    ).toEqual({ weekdays: [1, 3, 5], time: "08:30" });
    expect(formatDuration(125, "zh")).toBe("2 分 5 秒");
  });
});
