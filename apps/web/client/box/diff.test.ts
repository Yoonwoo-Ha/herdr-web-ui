import { expect, it } from "bun:test";
import { hunksOf } from "../../../../packages/wire/patch.ts";
import { besides, findsOf, folded, patchOfNew } from "./diff.ts";

it("reads a new file as Git writes one", () => {
  expect(hunksOf(patchOfNew("a.ts", "one\ntwo"))).toMatchObject([{ from: 1, after: 3, lines: [{ n: 1, text: "one", sign: "+" }, { n: 2, text: "two", sign: "+" }] }]);
  expect(patchOfNew("a.ts", "one\n")).toEndWith("@@ -0,0 +1,1 @@\n+one\n");
  expect(hunksOf(patchOfNew("a.ts", ""))).toEqual([]);
  // Git takes no name that ends its line, nor a file whose lines end in another way than they do
  expect(patchOfNew('a\tb\n"\x01가.ts', "one\r\n")).toBe('diff --git "a/a\\tb\\n\\"\\001가.ts" "b/a\\tb\\n\\"\\001가.ts"\nnew file mode 100644\n--- /dev/null\n+++ "b/a\\tb\\n\\"\\001가.ts"\n@@ -0,0 +1,1 @@\n+one\r\n');
});

it("leaves one line around each change, and tells where each part stands", () => {
  const [one, two, ...more] = folded(hunksOf("@@ -10,8 +10,8 @@\n a\n b\n-c\n+C\n d\n e\n f\n+g\n h\n-i\n"));
  expect(one).toEqual({ from: 11, was: 11, after: 14, lines: [{ n: 11, text: "b" }, { n: 12, text: "c", sign: "-" }, { n: 12, text: "C", sign: "+" }, { n: 13, text: "d" }] });
  expect([two!.from, two!.was, two!.after, two!.lines.map(({ text }) => text).join("")]).toEqual([15, 15, 18, "fghi"]);
  expect(more).toEqual([]);
});

it("finds words in the lines, and sets what went beside what came", () => {
  const hunks = hunksOf("@@ -1,4 +1,3 @@\n a a\n-b\n-c\n+a\n d\n");
  expect(findsOf(hunks, "a")).toEqual([{ hunk: 0, line: 0, from: 0, to: 1 }, { hunk: 0, line: 0, from: 2, to: 3 }, { hunk: 0, line: 3, from: 0, to: 1 }]);
  expect(findsOf(hunks, "")).toEqual([]);
  expect(besides(hunks[0]!.lines)).toEqual([[0, 0], [1, 3], [2, null], [4, 4]]);
});
