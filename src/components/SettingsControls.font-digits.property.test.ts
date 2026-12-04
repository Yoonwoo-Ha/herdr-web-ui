import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { typedStep } from "./SettingsControls.tsx";

test("mixed-width decimal digits obey the same inclusive range as ASCII digits (#3530)", () => {
  const size = fc.integer({ min: 0, max: 999 });
  fc.assert(fc.property(size, size, size, fc.integer({ min: 1, max: 7 }), (value, a, b, mask) => {
    const min = Math.min(a, b);
    const max = Math.max(a, b);
    const text = [...String(value)].reverse().map((digit, index) =>
      mask & (1 << index) ? String.fromCharCode(0xff10 + Number(digit)) : digit).reverse().join("");
    expect(typedStep(` ${text} `, min, max)).toBe(value >= min && value <= max ? value : null);
  }));
});
