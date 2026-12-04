import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { MINIMAP_TICK_MIN_PX, minimapSlots } from "./chatMinimap.ts";

test("fractional rails hold the maximum number of ticks without overlapping (#2757)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 500 }), fc.integer({ min: 1, max: 160 }), (turns, eighths) => {
    const rail = eighths / 8;
    const ticks = minimapSlots(turns, rail);
    expect(ticks).toBeGreaterThanOrEqual(1);
    expect(ticks).toBeLessThanOrEqual(turns);
    expect((ticks - 1) * MINIMAP_TICK_MIN_PX).toBeLessThanOrEqual(rail);
    if (ticks < turns) expect(ticks * MINIMAP_TICK_MIN_PX).toBeGreaterThan(rail);
  }));
});
