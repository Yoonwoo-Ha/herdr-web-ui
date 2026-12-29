import { expect, it } from "bun:test";
import { hunksOf } from "../../../../packages/wire/patch.ts";
import { changedIn, marksOf } from "./marked.ts";

const cut = (was: string, now: string): [string, string] | null => { const marks = marksOf(was, now); return marks && [was.slice(...marks.was), now.slice(...marks.now)]; };

it("marks the words in which a changed line differs, whole, and none where two lines have little in common", () => {
  expect(cut("  const total = price * count;", "  const total = price * amount;")).toEqual(["count", "amount"]);
  expect(cut("Sells apples.", "Sells apples with a cart.")).toEqual(["", " with a cart"]);
  expect(cut("가격을 정한다", "가격표를 정한다")).toEqual(["가격을", "가격표를"]);
  expect(cut("so good 😀!", "so good 😁!")).toEqual(["😀", "😁"]);
  expect(cut("यह किताब है", "यह किताबें है")).toEqual(["किताब", "किताबें"]);
  expect(cut("                    done();", "done();")).toEqual(["                    ", ""]);
  expect(cut("  return items.length === 0;", "  return items.every(({ count }) => count === 0);")).toEqual(["length === 0", "every(({ count }) => count === 0)"]);
  expect(cut("same", "same")).toEqual(["", ""]);
  expect(cut("        return null;", "        throw new Error(why);")).toBeNull();
});

it("takes lines that went for those that came right behind them only where they are as many", () => {
  const [hunk] = hunksOf("@@ -1,5 +1,6 @@\n a\n-let one = 1;\n-let two = 2;\n+let one = 10;\n+let two = 2;\n b\n-gone here\n+came here\n+and here\n");
  expect([...changedIn(hunk!.lines)]).toEqual([[1, [10, 11]], [3, [10, 12]]]);
});
