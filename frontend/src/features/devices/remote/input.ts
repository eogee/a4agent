// 输入边界的纯逻辑：剪贴板快捷键判定、鼠标抬起事件构造。抽成纯函数便于 vitest 直接覆盖。
// 交互语义见 docs/tmp-verify/phase6_input_edges.md（G2/G3）。

export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/**
 * 本地剪贴板粘贴键（Ctrl/Cmd+V、Shift+Insert）。
 * 剪贴板同步关闭时这类物理键不转发给对端：否则对端先执行「远端剪贴板粘贴」，随后又收到
 * onPaste 的 text，形成双路粘贴；文本统一由隐藏输入框的 onPaste 单路发送。
 * 是否吞键由 shouldSwallowPasteKey 按同步开关决定。
 */
export function isPasteShortcut(event: KeyLike): boolean {
  if ((event.ctrlKey || event.metaKey) && event.code === "KeyV") return true;
  return event.shiftKey && event.code === "Insert";
}

/**
 * 粘贴快捷键是否由本地吞掉（决策 D2）。
 * 同步关 → 吞键，文本走 onPaste 单路注入（与 0.8.5 一致）；
 * 同步开 → 不吞，Ctrl/Cmd+V、Shift+Insert 照常转发给对端，由对端剪贴板出内容。
 */
export function shouldSwallowPasteKey(clipboardSync: boolean, event: KeyLike): boolean {
  return !clipboardSync && isPasteShortcut(event);
}

export interface MouseUpEvent {
  type: "mouseButton";
  button: string;
  down: false;
}

/** 已按下按钮集合 → 一组抬起事件（指针取消、capture 丢失、窗口兜底共用）。 */
export function mouseUpEvents(buttons: Iterable<string>): MouseUpEvent[] {
  return Array.from(buttons, (button) => ({ type: "mouseButton", button, down: false }));
}
