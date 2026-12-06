import { apiGet, apiSend } from "@/lib/api";
import type {
  StrataAdoptResult,
  StrataComponents,
  StrataConfig,
  StrataConfigSavePayload,
  StrataConflict,
  StrataLogLine,
  StrataPrepareProgress,
  StrataProgress,
  StrataStatus,
  StrataUpdateCheck,
} from "./types";

const BASE = "/strata";

/** /api/v1/strata/* 的薄封装；所有异常交给调用方用 errorMessage 呈现。 */
export interface StrataAction {
  ok: boolean;
  error?: string;
}

export const strataApi = {
  status: () => apiGet<StrataStatus>(`${BASE}/status`),
  start: () => apiSend<StrataAction>(`${BASE}/start`, "POST"),
  stop: () => apiSend<StrataAction>(`${BASE}/stop`, "POST"),
  logs: (afterId: number) =>
    apiGet<{ lines: StrataLogLine[] }>(`${BASE}/logs?after_id=${afterId}`),
  config: () => apiGet<StrataConfig>(`${BASE}/config`),
  saveConfig: (payload: StrataConfigSavePayload) =>
    apiSend<StrataAction>(`${BASE}/config`, "POST", payload),
  components: () => apiGet<StrataComponents>(`${BASE}/components`),
  adopt: (runConfigPath: string) =>
    apiSend<StrataAdoptResult>(`${BASE}/model/adopt`, "POST", { run_config_path: runConfigPath }),
  checkUpdate: (force: boolean) =>
    apiGet<StrataUpdateCheck>(`${BASE}/update/check?force=${force ? "1" : "0"}`),
  applyUpdate: () => apiSend<StrataAction>(`${BASE}/update/apply`, "POST"),
  updateProgress: () => apiGet<StrataProgress>(`${BASE}/update/progress`),
  rollback: () => apiSend<StrataAction>(`${BASE}/update/rollback`, "POST"),
  conflict: () => apiGet<StrataConflict>(`${BASE}/conflict`),
  prepareStart: (payload: {
    source_gguf: string;
    out_dir: string;
    mtp_gguf?: string;
    mmproj?: string;
    model_name?: string;
  }) => apiSend<StrataAction>(`${BASE}/model/prepare`, "POST", payload),
  prepareProgress: () =>
    apiGet<StrataPrepareProgress>(`${BASE}/model/prepare/progress`),
  prepareCancel: () =>
    apiSend<StrataPrepareProgress>(`${BASE}/model/prepare/cancel`, "POST"),
};
