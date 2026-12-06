import { describe, expect, it } from "vitest";

import { isPasteShortcut, mouseUpEvents } from "./input";

function key(code: string, over: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) {
  return { code, ctrlKey: false, metaKey: false, shiftKey: false, ...over };
}

describe("clipboard shortcuts (G2)", () => {
  it("treats Ctrl/Cmd+V and Shift+Insert as local paste", () => {
    expect(isPasteShortcut(key("KeyV", { ctrlKey: true }))).toBe(true);
    expect(isPasteShortcut(key("KeyV", { metaKey: true }))).toBe(true);
    expect(isPasteShortcut(key("KeyV", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isPasteShortcut(key("Insert", { shiftKey: true }))).toBe(true);
  });

  it("keeps other keys (including copy) forwarding", () => {
    expect(isPasteShortcut(key("KeyV"))).toBe(false);
    expect(isPasteShortcut(key("KeyC", { ctrlKey: true }))).toBe(false);
    expect(isPasteShortcut(key("Insert"))).toBe(false);
    // Ctrl+Insert 是复制，不是粘贴
    expect(isPasteShortcut(key("Insert", { ctrlKey: true }))).toBe(false);
    expect(isPasteShortcut(key("Insert", { ctrlKey: true, shiftKey: true }))).toBe(true);
  });
});

describe("pointer release events (G3)", () => {
  it("builds one up event per pressed button", () => {
    expect(mouseUpEvents(["left", "right"])).toEqual([
      { type: "mouseButton", button: "left", down: false },
      { type: "mouseButton", button: "right", down: false },
    ]);
    expect(mouseUpEvents([])).toEqual([]);
  });
});
