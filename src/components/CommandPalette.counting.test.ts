import { describe, expect, spyOn, test } from "bun:test";
import { countPaletteRow, paletteUse } from "./CommandPalette.tsx";

describe("palette rows in the usage counts", () => {
  test("palette rows count as their action", () => {
    expect([paletteUse("split-right"), paletteUse("split-down-open"), paletteUse("settings")]).toEqual(["split", "split", "settings"]);
    expect(paletteUse("find")).toBeUndefined();
  });

  test("a row's count that fails is logged and stands in nobody's way", () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => countPaletteRow({ counted: () => { throw new Error("storage full"); } }, "settings")).not.toThrow();
      expect(logged).toHaveBeenCalled();
    } finally { logged.mockRestore(); }
  });
});
