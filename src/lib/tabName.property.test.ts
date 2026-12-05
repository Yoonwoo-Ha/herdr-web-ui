import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { customTabLabel } from "./tabName.ts";

test("a numeric label equal to the stable tab number becomes custom when its position changes (#723)", () => {
  fc.assert(fc.property(fc.integer({ min: 2, max: 1000 }), fc.nat({ max: 999 }), (number, offset) => {
    const place = 1 + offset % (number - 1);
    const tab = { label: ` ${number} `, number };
    expect(customTabLabel(tab, number)).toBeNull();
    expect(customTabLabel(tab, place)).toBe(String(number));
  }));
});
