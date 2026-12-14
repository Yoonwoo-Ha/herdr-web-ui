import { describe, expect, it } from "bun:test";
import { beginLayoutResize, isLayoutResizing, onLayoutResizing } from "./resizeHold.ts";

describe("resizeHold", () => {
  it("ref-counts overlapping layout resize holds and notifies only on idle/active transitions", () => {
    const seen: boolean[] = [];
    const off = onLayoutResizing(() => { seen.push(isLayoutResizing()); });
    try {
      expect(isLayoutResizing()).toBe(false);
      const endA = beginLayoutResize();
      expect(isLayoutResizing()).toBe(true);
      const endB = beginLayoutResize();
      expect(isLayoutResizing()).toBe(true);
      expect(seen).toEqual([true]);

      endA();
      // releasing the same handle twice is a no-op and must not prematurely release B
      endA();
      expect(isLayoutResizing()).toBe(true);
      expect(seen).toEqual([true]);

      endB();
      expect(isLayoutResizing()).toBe(false);
      expect(seen).toEqual([true, false]);
    } finally {
      off();
    }
  });
});
