import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { shortTabLabel } from "./tabLabels.ts";

const word = fc.string({ unit: fc.constantFrom("a", "B", "c", "d", "e", "f"), minLength: 2, maxLength: 5 });
const stamp = "20261104-101500-0a1b2c3d";

test("an image mention cannot absorb later user words before an upload-shaped name (#2762)", () => {
  fc.assert(fc.property(word, word, fc.constantFrom("png", "webp", "jpeg"), (stem, verb, ext) => {
    const instruction = `${verb} docs/${stem}-${stamp}.png now`;
    expect(shortTabLabel(`@/tmp/${stem}.${ext} ${instruction}`)).toBe(shortTabLabel(instruction));
  }));
});
