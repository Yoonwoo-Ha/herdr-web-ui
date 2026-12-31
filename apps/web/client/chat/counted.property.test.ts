import { expect, it } from "bun:test";
import type { Tokens } from "marked";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { countedIn } from "./counted.ts";
import { tokensOf } from "./lexer.ts";

it("shows the numbers of a list as somebody wrote them, and has room for the widest of them (#2096, #3941)", () => {
  const number = fc.oneof(fc.nat(12), fc.nat(999_999_999));
  fc.assert(fc.property(fc.oneof(fc.array(number, { minLength: 1, maxLength: 12 }), fc.tuple(number, fc.integer({ min: 1, max: 12 })).map(([one, times]) => Array<number>(times).fill(one))), (written) => {
    const list = tokensOf(written.map((one) => `${one}. word`).join("\n"))[0] as Tokens.List, { numbers, own, digits } = countedIn(list);
    // the first two that are the same leave the counting to whoever shows the list
    expect(numbers).toEqual(written.length > 1 && written[1] === written[0] ? written.map((_, i) => written[0]! + i) : written);
    // a browser goes on from the one before where an item does not say its own
    expect(own || numbers.every((one, i) => i === 0 || one === numbers[i - 1]! + 1)).toBe(true);
    expect(digits).toBe(Math.max(...numbers.map((one) => String(one).length)));
  }), { examples: [[[1, 10, 100]], [[1, 4]], [[3, 0, 5]], [[1, 1, 1]], [[9, 9]], [[99, 100]]] });
});
