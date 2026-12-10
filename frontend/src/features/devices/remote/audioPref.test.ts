import { describe, expect, it } from "vitest";

import { AUDIO_ENABLED_STORAGE_KEY, readAudioEnabled, writeAudioEnabled } from "./audioPref";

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

describe("audio preference", () => {
  it("defaults to disabled when nothing is remembered", () => {
    expect(readAudioEnabled(fakeStore())).toBe(false);
    expect(readAudioEnabled(null)).toBe(false);
  });

  it("remembers the last choice through the shared key", () => {
    const store = fakeStore();
    writeAudioEnabled(true, store);
    expect(store.data.get(AUDIO_ENABLED_STORAGE_KEY)).toBe("1");
    expect(readAudioEnabled(store)).toBe(true);
    writeAudioEnabled(false, store);
    expect(store.data.get(AUDIO_ENABLED_STORAGE_KEY)).toBe("0");
    expect(readAudioEnabled(store)).toBe(false);
  });

  it("accepts boolean-ish values and ignores garbage", () => {
    expect(readAudioEnabled(fakeStore({ [AUDIO_ENABLED_STORAGE_KEY]: "true" }))).toBe(true);
    expect(readAudioEnabled(fakeStore({ [AUDIO_ENABLED_STORAGE_KEY]: "1" }))).toBe(true);
    expect(readAudioEnabled(fakeStore({ [AUDIO_ENABLED_STORAGE_KEY]: "0" }))).toBe(false);
    expect(readAudioEnabled(fakeStore({ [AUDIO_ENABLED_STORAGE_KEY]: "" }))).toBe(false);
    expect(readAudioEnabled(fakeStore({ [AUDIO_ENABLED_STORAGE_KEY]: "??" }))).toBe(false);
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
    expect(readAudioEnabled(broken)).toBe(false);
    expect(() => writeAudioEnabled(true, broken)).not.toThrow();
    expect(() => writeAudioEnabled(true, null)).not.toThrow();
  });
});
