import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { altOtherKeySequence } from "./keys.ts";

test("Alt chords in modifyOtherKeys mode encode the typed code point and the shift modifier (#4937)", () => {
  const codePoint = fc.oneof(fc.integer({ min: 32, max: 126 }), fc.integer({ min: 0x4e00, max: 0x9fff }),
    fc.integer({ min: 0x1f300, max: 0x1f64f }));
  fc.assert(fc.property(codePoint, fc.boolean(), fc.boolean(), (point, shifted, dead) => {
    const character = String.fromCodePoint(point);
    const event = { key: dead ? "Dead" : character, shiftKey: shifted };
    const typed = `\x1b${character}`;
    expect(altOtherKeySequence(event, typed, 2)).toBe(`\x1b[27;${shifted ? 4 : 3};${point}~`);
    expect(altOtherKeySequence(event, typed, 1)).toBeNull();
  }));
});
