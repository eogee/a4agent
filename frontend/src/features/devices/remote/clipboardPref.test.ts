import { describe, expect, it } from "vitest";

import { readClipboardSyncPref, writeClipboardSyncPref, CLIPBOARD_SYNC_STORAGE_KEY } from "./clipboardPref";

function fakeStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("clipboard sync preference (D1)", () => {
  it("defaults to enabled when nothing is remembered", () => {
    expect(readClipboardSyncPref(fakeStore())).toBe(true);
    expect(readClipboardSyncPref(null)).toBe(true);
  });

  it("remembers the last choice through the shared key", () => {
    const store = fakeStore();
    writeClipboardSyncPref(false, store);
    expect(store.data.get(CLIPBOARD_SYNC_STORAGE_KEY)).toBe("0");
    expect(readClipboardSyncPref(store)).toBe(false);
    writeClipboardSyncPref(true, store);
    expect(readClipboardSyncPref(store)).toBe(true);
  });

  it("accepts boolean-ish values and ignores garbage", () => {
    expect(readClipboardSyncPref(fakeStore({ [CLIPBOARD_SYNC_STORAGE_KEY]: "false" }))).toBe(false);
    expect(readClipboardSyncPref(fakeStore({ [CLIPBOARD_SYNC_STORAGE_KEY]: "1" }))).toBe(true);
    expect(readClipboardSyncPref(fakeStore({ [CLIPBOARD_SYNC_STORAGE_KEY]: "" }))).toBe(true);
    expect(readClipboardSyncPref(fakeStore({ [CLIPBOARD_SYNC_STORAGE_KEY]: "??" }))).toBe(true);
  });

  it("survives a store that throws (privacy mode)", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readClipboardSyncPref(broken)).toBe(true);
    expect(() => writeClipboardSyncPref(false, broken)).not.toThrow();
    expect(() => writeClipboardSyncPref(false, null)).not.toThrow();
  });
});
