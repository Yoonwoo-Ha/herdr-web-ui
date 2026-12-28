import { describe, expect, it } from "bun:test";

import { browserStorage, hideSetupRow, setupRowOn, setupRowState, usageReadAllowed } from "./firstHints.ts";

const memory = () => {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
};

describe("the guide's usage read", () => {
  it("waits for Continue, and once usage was on reads only while the server's settings say it stays on", () => {
    expect(usageReadAllowed(null, true, true)).toBe(false);
    expect(usageReadAllowed("1", false, false)).toBe(true);
    expect(usageReadAllowed("on", true, true)).toBe(true);
    expect(usageReadAllowed("on", true, false)).toBe(false);
    expect(usageReadAllowed("on", false, true)).toBe(false);
  });
});

describe("the sidebar's setup row", () => {
  it("shows only once a begun guide closed, and stays hidden once hidden", () => {
    const storage = memory();
    expect(setupRowState(storage)).toBeNull();
    setupRowOn(storage);
    expect(setupRowState(storage)).toBe("on");
    hideSetupRow(storage);
    setupRowOn(storage);
    expect(setupRowState(storage)).toBe("hidden");
  });
});

describe("browserStorage", () => {
  it("is null where reading the store itself throws, rather than taking the app down", () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: Object.defineProperty({}, "localStorage", { get: () => { throw new DOMException("blocked", "SecurityError"); } }) });
    try {
      expect(browserStorage()).toBeNull();
    } finally {
      if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window");
    }
  });
});
