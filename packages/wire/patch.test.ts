import { expect, test } from "bun:test";
import { hunksOf } from "./patch.ts";

test("each line has the number it has in the file as it was or as it is now", () => {
  const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -3,3 +3,4 @@ function a\n one\n-two\n+2\n+@@ -1 +1 @@\n three\n\\ No newline at end of file\n@@ -20,2 +21,0 @@\n--- gone\n-too\n";
  expect(hunksOf(patch)).toEqual([
    { from: 3, was: 3, after: 7, lines: [{ n: 3, text: "one" }, { n: 4, text: "two", sign: "-" }, { n: 4, text: "2", sign: "+" }, { n: 5, text: "@@ -1 +1 @@", sign: "+" }, { n: 6, text: "three" }] },
    { from: 22, was: 20, after: 22, lines: [{ n: 20, text: "-- gone", sign: "-" }, { n: 21, text: "too", sign: "-" }] },
  ]);
  expect(hunksOf("Binary files a/x.png and b/x.png differ\n")).toEqual([]);
});
