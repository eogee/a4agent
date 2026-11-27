import type { ModelInfo } from "./types";

export const ENGINE_BACKENDS = ["auto", "cuda", "vulkan", "cpu"] as const;

export function wizardSteps(enginePresent: boolean): string[] {
  return enginePresent
    ? ["hw", "dirs", "model", "port"]
    : ["engine", "hw", "dirs", "model", "port"];
}

function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function pickDefaultModel(models: ModelInfo[]): string {
  const valid = models.filter((model) => model.ok);
  if (!valid.length) return "";
  const preferred = valid.find((model) => {
    const name = basename(model.file_path).toLowerCase();
    return name.includes("ornith") && /(^|[^0-9])9b/.test(name);
  });
  return (preferred ?? valid[0]).file_path;
}

export function engineModeFor(packId: string): "auto" | "cuda" | "vulkan" | "cpu" {
  if (packId === "cuda134" || packId === "cuda124") return "cuda";
  if (packId === "vulkan") return "vulkan";
  if (packId === "cpu") return "cpu";
  return "auto";
}
