import { describe, expect, it } from "vitest";
import { matchTokens } from "./search";

describe("inventory search", () => {
  it("空关键词恒命中", () => {
    expect(matchTokens(["alpha"], "")).toBe(true);
    expect(matchTokens(["alpha"], "   ")).toBe(true);
  });

  it("空格分词为 AND，大小写不敏感", () => {
    const group = ["Shared Skill", "项目根 D:\\Work\\Demo", "desc"];
    expect(matchTokens(group, "shared demo")).toBe(true);
    expect(matchTokens(group, "shared missing")).toBe(false);
    expect(matchTokens(group, "D:\\WORK")).toBe(true);
  });

  it("可匹配名称、描述与项目根的组合文本", () => {
    expect(matchTokens(["alpha", "beta"], "alp bet")).toBe(true);
  });
});
