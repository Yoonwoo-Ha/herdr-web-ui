import { expect, it } from "bun:test";
import { foldersOf, isTest, treeOf } from "./tree.ts";

it("puts files under their folders, and folders that hold only one in one row", () => {
  const tree = treeOf(["README.md", "src/a/b/one.ts", "src/a/b/two.ts", "src/three.ts", "web/deep/four.ts"]);
  expect(tree).toEqual([0,
    { path: "src", name: "src", files: 3, entries: [{ path: "src/a/b", name: "a/b", files: 2, entries: [1, 2] }, 3] },
    { path: "web/deep", name: "web/deep", files: 1, entries: [4] }]);
  expect(foldersOf(tree)).toEqual(["src", "src/a/b", "web/deep"]);
});

it("knows a test by its name or its folder", () => {
  const all = ["src/cart.test.ts", "tests/run.sh", "pkg/cart_test.go", "test_cart.py", "app/CartTest.java", "x.snap"];
  expect(all.filter(isTest)).toEqual(all);
  expect(["src/latest.ts", "contest/a.ts", "src/testing.ts", "Contest.md"].filter(isTest)).toEqual([]);
});
