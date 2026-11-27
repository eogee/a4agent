import { describe, expect, it } from "vitest";
import { translateTemplate, translateText } from "./core";

describe("i18n core", () => {
  it("精确词条：中英双向口径", () => {
    expect(translateText("任务下发", "zh")).toBe("任务下发");
    expect(translateText("任务下发", "en")).toBe("Tasks");
    expect(translateText("不存在的中文", "en")).toBe("不存在的中文");
  });

  it("模板占位：中文直填，英文按词条翻译后填", () => {
    expect(translateTemplate("该页将在 {0} 中迁移", ["WF1"], "zh")).toBe("该页将在 WF1 中迁移");
    expect(translateTemplate("该页将在 {0} 中迁移", ["WF1"], "en")).toBe(
      "This page will be migrated in WF1",
    );
    expect(translateTemplate("读取失败：{0}", ["EACCES"], "en")).toBe("Failed to read: EACCES");
  });
});
