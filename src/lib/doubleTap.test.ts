import { describe, expect, it } from "bun:test";
import { createDoubleTap, DOUBLE_TAP_GAP_MS, DOUBLE_TAP_PRESS_MS, DOUBLE_TAP_SLOP_PX } from "./doubleTap.ts";

describe("double tap", () => {
  const tap = (taps: ReturnType<typeof createDoubleTap>, x: number, at: number, held = 50, fingers = 1): boolean => {
    taps.start({ x, y: 100, at }, fingers);
    return taps.end({ x, y: 100, at: at + held });
  };

  it("fires on the second of two quick, still taps in one place, then starts over", () => {
    const taps = createDoubleTap();
    expect(tap(taps, 100, 0)).toBe(false);
    expect(tap(taps, 105, 150)).toBe(true);
    expect(tap(taps, 105, 300)).toBe(false);
  });

  it("ignores a slow second tap, a far one, a long press and a drag", () => {
    const slow = createDoubleTap();
    tap(slow, 100, 0);
    expect(tap(slow, 100, 50 + DOUBLE_TAP_GAP_MS + 1)).toBe(false);

    const far = createDoubleTap();
    tap(far, 100, 0);
    expect(tap(far, 100 + DOUBLE_TAP_SLOP_PX + 1, 150)).toBe(false);

    const press = createDoubleTap();
    tap(press, 100, 0);
    expect(tap(press, 100, 150, DOUBLE_TAP_PRESS_MS + 1)).toBe(false);

    const drag = createDoubleTap();
    tap(drag, 100, 0);
    drag.start({ x: 100, y: 100, at: 150 }, 1);
    expect(drag.end({ x: 100, y: 100 + DOUBLE_TAP_SLOP_PX + 1, at: 200 })).toBe(false);
  });

  it("ignores a touch that strays beyond the slop and comes back before it lifts", () => {
    const taps = createDoubleTap();
    tap(taps, 100, 0);
    taps.start({ x: 100, y: 100, at: 150 }, 1);
    taps.move({ x: 100 + DOUBLE_TAP_SLOP_PX + 30, y: 100, at: 170 });
    taps.move({ x: 100, y: 100, at: 190 });
    expect(taps.end({ x: 100, y: 100, at: 200 })).toBe(false);
  });

  it("never counts a second finger or a cancelled touch", () => {
    const pinch = createDoubleTap();
    tap(pinch, 100, 0);
    pinch.start({ x: 100, y: 100, at: 150 }, 2);
    expect(pinch.end({ x: 100, y: 100, at: 200 })).toBe(false);

    const cancelled = createDoubleTap();
    tap(cancelled, 100, 0);
    cancelled.cancel();
    expect(tap(cancelled, 100, 150)).toBe(false);
  });
});
