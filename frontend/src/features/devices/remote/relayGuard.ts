// 官方中继护栏的纯逻辑：数据面连续未直连达到阈值即中止会话。
// 官方默认中继只承载信令；对称 NAT / CGNAT 场景打洞失败时不让画面走官方中继。

export const OFFICIAL_RELAY_NO_DIRECT_LIMIT = 3;

/** 连续未直连样本计数：直连即清零。 */
export function nextNoDirectStreak(streak: number, direct: boolean): number {
  return direct ? 0 : streak + 1;
}

/** 官方中继且连续未直连达到阈值 → 应中止会话。 */
export function shouldAbortOfficialRelay(official: boolean, streak: number): boolean {
  return official && streak >= OFFICIAL_RELAY_NO_DIRECT_LIMIT;
}
