import { expect, it } from "bun:test";
import { hunksOf } from "../../protocol/patch.ts";
import { besides, findsOf, patchOfNew } from "./diff.ts";

it("reads a new file as Git writes one", () => {
  expect(hunksOf(patchOfNew("a.ts", "one\ntwo"))).toMatchObject([{ from: 1, after: 3, lines: [{ n: 1, text: "one", sign: "+" }, { n: 2, text: "two", sign: "+" }] }]);
  expect(patchOfNew("a.ts", "one\n")).toEndWith("@@ -0,0 +1,1 @@\n+one\n");
  expect(hunksOf(patchOfNew("a.ts", ""))).toEqual([]);
  // Git takes no name that ends its line, nor a file whose lines end in another way than they do
  expect(patchOfNew('a\tb\n"\x01가.ts', "one\r\n")).toBe('diff --git "a/a\\tb\\n\\"\\001가.ts" "b/a\\tb\\n\\"\\001가.ts"\nnew file mode 100644\n--- /dev/null\n+++ "b/a\\tb\\n\\"\\001가.ts"\n@@ -0,0 +1,1 @@\n+one\r\n');
});

it("finds words in the lines, and sets what went beside what came", () => {
  const hunks = hunksOf("@@ -1,4 +1,3 @@\n a a\n-b\n-c\n+a\n d\n");
  expect(findsOf(hunks, "a")).toEqual([{ hunk: 0, line: 0, from: 0, to: 1 }, { hunk: 0, line: 0, from: 2, to: 3 }, { hunk: 0, line: 3, from: 0, to: 1 }]);
  expect(findsOf(hunks, "")).toEqual([]);
  expect(besides(hunks[0]!.lines)).toEqual([[0, 0], [1, 3], [2, null], [4, 4]]);
});
