// 剪贴板同步的本地记忆（决策 D1：默认开、会话内可关、记住上次选择）。
// 取值只落一个 "1"/"0" 标记，绝不落剪贴板内容；存储不可用（隐私模式）时按缺省开处理。

/** localStorage 键名：连接对话框与工具栏开关共用，保证「上次选择」一致。 */
export const CLIPBOARD_SYNC_STORAGE_KEY = "a4agent.remote.clipboardSync";

/** 只用到 getItem/setItem 的最小存储接口，便于单测注入假实现。 */
export interface PrefStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStore(): PrefStore | null {
  // vitest 环境没有 DOM：显式判空，读不到就按缺省值走
  if (typeof localStorage === "undefined") return null;
  return localStorage;
}

/** 读取上次选择（缺省/无法解析 → true，对应 D1「默认开」）。 */
export function readClipboardSyncPref(store: PrefStore | null = defaultStore()): boolean {
  if (!store) return true;
  try {
    const raw = store.getItem(CLIPBOARD_SYNC_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
  } catch {
    // 本地缓存读不到不影响本次会话
  }
  return true;
}

/** 记住本次选择（写失败静默：不影响当前会话行为）。 */
export function writeClipboardSyncPref(enabled: boolean, store: PrefStore | null = defaultStore()): void {
  if (!store) return;
  try {
    store.setItem(CLIPBOARD_SYNC_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 忽略写失败
  }
}
