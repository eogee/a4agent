import { describe, expect, it } from "vitest";
import { engineModeFor, pickDefaultModel, wizardSteps } from "./logic";
import type { ModelInfo } from "./types";

function model(path: string, ok = true): ModelInfo {
  return {
    file_path: path,
    file_size: 1,
    ok,
    error: "",
    arch: "",
    layers: 0,
    head_count: 0,
    head_count_kv: 0,
    embedding_length: 0,
    native_context: 0,
    full_attn_interval: 0,
    nextn_predict_layers: 0,
    has_nextn_tensors: false,
    quant_label: "",
    alias: "",
    is_default: false,
    size_gb: 1,
  };
}

describe("llama logic", () => {
  it("向导步骤按是否已有引擎切换", () => {
    expect(wizardSteps(false)).toEqual(["engine", "hw", "dirs", "model", "port"]);
    expect(wizardSteps(true)).toEqual(["hw", "dirs", "model", "port"]);
  });

  it("默认模型优先 ornith 9B，否则第一个可用模型", () => {
    expect(
      pickDefaultModel([
        model("D:/models/qwen3-27b.gguf"),
        model("D:/models/ornith-1.5-9b-q4.gguf"),
      ]),
    ).toBe("D:/models/ornith-1.5-9b-q4.gguf");
    expect(pickDefaultModel([model("D:/models/qwen3-27b.gguf")])).toBe(
      "D:/models/qwen3-27b.gguf",
    );
    expect(pickDefaultModel([model("D:/models/broken.gguf", false)])).toBe("");
  });

  it("引擎包映射到设置页后端", () => {
    expect(engineModeFor("cuda134")).toBe("cuda");
    expect(engineModeFor("vulkan")).toBe("vulkan");
    expect(engineModeFor("cpu")).toBe("cpu");
    expect(engineModeFor("unknown")).toBe("auto");
  });
});
