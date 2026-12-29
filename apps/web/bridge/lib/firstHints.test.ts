import { describe, expect, it } from "bun:test";

import { browserStorage } from "./firstHints.ts";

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
