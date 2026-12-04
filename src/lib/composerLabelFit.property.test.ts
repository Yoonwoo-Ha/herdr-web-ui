import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { composerLabelDraw } from "./composerLabelFit.ts";

test("a clipped label at its fractional minimum steps out despite clientWidth rounding (#4160)", () => {
  fc.assert(fc.property(fc.integer({ min: 8, max: 96 }), fc.integer({ min: 50, max: 99 }), (pixels, hundredths) => {
    const modelFloor = pixels + hundredths / 100;
    const modelWidth = Math.round(modelFloor);
    expect(composerLabelDraw("no-effort", { modelClipped: true, modelWidth, modelFloor })).toBe("out");
    expect(composerLabelDraw("no-effort", { modelClipped: true, modelWidth: modelWidth + 1, modelFloor })).toBe("no-effort");
    expect(composerLabelDraw("no-effort", { modelClipped: false, modelWidth, modelFloor })).toBe("no-effort");
  }));
});
