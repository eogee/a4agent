// 远程声音的本地记忆（默认关；用户打开过一次后，下次连接在首个用户手势时自动开启）。
// 取值只落一个 "1"/"0" 标记；存储不可用（隐私模式）时按缺省关处理。

/** localStorage 键名：声音开关共用，保证「上次选择」一致。 */
export const AUDIO_ENABLED_STORAGE_KEY = "a4agent.remote.audioEnabled";

/** 只用到 getItem/setItem 的最小存储接口，便于单测注入假实现。 */
export interface AudioPrefStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStore(): AudioPrefStore | null {
  // vitest 环境没有 DOM：显式判空，读不到就按缺省值走
  if (typeof localStorage === "undefined") return null;
  return localStorage;
}

/** 读取上次选择（缺省/无法解析 → false：声音默认关，开启必须经用户手势）。 */
export function readAudioEnabled(store: AudioPrefStore | null = defaultStore()): boolean {
  if (!store) return false;
  try {
    const raw = store.getItem(AUDIO_ENABLED_STORAGE_KEY);
    return raw === "1" || raw === "true";
  } catch {
    // 本地缓存读不到不影响本次会话
    return false;
  }
}

/** 记住本次选择（写失败静默：不影响当前会话行为）。 */
export function writeAudioEnabled(enabled: boolean, store: AudioPrefStore | null = defaultStore()): void {
  if (!store) return;
  try {
    store.setItem(AUDIO_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 忽略写失败
  }
}
