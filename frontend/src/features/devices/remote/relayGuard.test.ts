import { describe, expect, it } from "vitest";

import {
  OFFICIAL_RELAY_NO_DIRECT_LIMIT,
  nextNoDirectStreak,
  shouldAbortOfficialRelay,
} from "./relayGuard";

describe("official relay guard", () => {
  it("resets the streak as soon as a direct sample arrives", () => {
    let streak = 0;
    streak = nextNoDirectStreak(streak, false);
    streak = nextNoDirectStreak(streak, false);
    expect(streak).toBe(2);
    streak = nextNoDirectStreak(streak, true);
    expect(streak).toBe(0);
  });

  it("aborts only on the official relay after the threshold", () => {
    const limit = OFFICIAL_RELAY_NO_DIRECT_LIMIT;
    expect(shouldAbortOfficialRelay(true, limit - 1)).toBe(false);
    expect(shouldAbortOfficialRelay(true, limit)).toBe(true);
    // 自定义中继不受限（用户自己的带宽）
    expect(shouldAbortOfficialRelay(false, limit + 10)).toBe(false);
  });
});
