import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { boxDrawing } from "./terminalBoxGlyphs.ts";

test("complementary upper and lower block glyphs tile a cell with neither overlap nor a seam (#295)", () => {
  const extent = fc.integer({ min: 16, max: 256 }).map((n) => n / 8);
  fc.assert(fc.property(extent, extent, fc.integer({ min: 10, max: 28 }), (width, height, font) => {
    const top = boxDrawing("▀", width, height, font)?.rects;
    const bottom = boxDrawing("▄", width, height, font)?.rects;
    expect([top, bottom]).toEqual([
      [{ x: 0, y: 0, w: width, h: height / 2 }],
      [{ x: 0, y: height / 2, w: width, h: height / 2 }],
    ]);
  }));
});
