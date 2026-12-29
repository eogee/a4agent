import { describe, expect, it } from "vitest";

import { isModifierCode, isPasteShortcut, mouseUpEvents, shouldSwallowPasteKey, staleModifierCodes } from "./input";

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

describe("paste strategy by clipboard sync (D2)", () => {
  it("keeps swallowing paste keys when sync is off (0.8.5 behaviour)", () => {
    expect(shouldSwallowPasteKey(false, key("KeyV", { ctrlKey: true }))).toBe(true);
    expect(shouldSwallowPasteKey(false, key("KeyV", { metaKey: true }))).toBe(true);
    expect(shouldSwallowPasteKey(false, key("Insert", { shiftKey: true }))).toBe(true);
    expect(shouldSwallowPasteKey(false, key("KeyV", { ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  it("forwards paste keys to the peer when sync is on", () => {
    expect(shouldSwallowPasteKey(true, key("KeyV", { ctrlKey: true }))).toBe(false);
    expect(shouldSwallowPasteKey(true, key("KeyV", { metaKey: true }))).toBe(false);
    expect(shouldSwallowPasteKey(true, key("Insert", { shiftKey: true }))).toBe(false);
  });

  it("never swallows ordinary keys in either state", () => {
    for (const sync of [true, false]) {
      expect(shouldSwallowPasteKey(sync, key("KeyC", { ctrlKey: true }))).toBe(false);
      expect(shouldSwallowPasteKey(sync, key("KeyV"))).toBe(false);
      expect(shouldSwallowPasteKey(sync, key("Insert", { ctrlKey: true }))).toBe(false);
    }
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

describe("stale modifier healing (G7)", () => {
  const mods = (over: Partial<{ altKey: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => ({
    altKey: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    ...over,
  });

  it("reports Alt as stale when the browser says it is no longer held", () => {
    // Alt 卡住时按 Ctrl+A：事件 altKey=false，镜像里 AltLeft 还按着 → 必须先补发 Alt 抬起
    const pressed = new Set(["AltLeft", "KeyA"]);
    expect(staleModifierCodes(pressed, mods({ ctrlKey: true }))).toEqual(["AltLeft"]);
  });

  it("keeps modifiers that the event still reports as held", () => {
    const pressed = new Set(["AltLeft", "ControlLeft", "ShiftLeft"]);
    expect(staleModifierCodes(pressed, mods({ altKey: true, ctrlKey: true, shiftKey: true }))).toEqual([]);
    expect(staleModifierCodes(pressed, mods())).toEqual(["AltLeft", "ControlLeft", "ShiftLeft"]);
  });

  it("recognises every side of the modifier keys", () => {
    expect(staleModifierCodes(new Set(["AltRight"]), mods())).toEqual(["AltRight"]);
    expect(staleModifierCodes(new Set(["MetaLeft"]), mods())).toEqual(["MetaLeft"]);
    expect(staleModifierCodes(new Set(["OSRight"]), mods())).toEqual(["OSRight"]);
  });

  it("ignores non-modifier keys in the mirror", () => {
    expect(staleModifierCodes(new Set(["KeyA", "F1"]), mods())).toEqual([]);
  });

  it("classifies modifier codes for the keyup bypass", () => {
    for (const code of ["AltLeft", "AltRight", "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight", "OSLeft", "OSRight"]) {
      expect(isModifierCode(code)).toBe(true);
    }
    expect(isModifierCode("KeyA")).toBe(false);
    expect(isModifierCode("Escape")).toBe(false);
  });
});
