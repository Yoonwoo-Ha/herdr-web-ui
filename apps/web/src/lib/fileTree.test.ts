import { describe, expect, it } from "bun:test";

import type { DirectoryListing } from "../../../../packages/protocol/protocol.ts";
import { comparePaths, folderRows, foldText, isUnder, pathRows, treeStep, type FolderRead, type TreeRow } from "./fileTree.ts";

const words = { reading: "Loading…", empty: "Nothing here", cut: (shown: number) => `first ${shown}` };
const read = (path: string, directories: string[], files: string[], truncated = false): [string, FolderRead] =>
  [path, { state: "read", listing: { path, parent: null, home: "/home/a", directories, files: files.map((name) => ({ name, size: 1 })), truncated } satisfies DirectoryListing }];
const drawn = (rows: readonly TreeRow[]): string[] => rows.map((row) => `${"  ".repeat(row.depth)}${row.kind === "note" ? `(${row.text})` : row.kind === "naming" ? "[new]" : row.kind === "folder" ? `${row.open ? "v" : ">"} ${row.name}` : row.name}`);

describe("the folders of a PC as rows", () => {
  it("opens one folder inside another and reads only what was opened", () => {
    const folders = new Map([read("/w", ["docs", "src"], ["README.md"]), read("/w/src", ["lib"], ["App.tsx"])]);
    expect(drawn(folderRows("/w", folders, new Set(["/w/src", "/w/src/lib"]), words))).toEqual([
      "> docs", "v src", "  v lib", "    (Loading…)", "  App.tsx", "README.md",
    ]);
  });

  it("names a row by its full path and its place among its folder's rows", () => {
    const rows = folderRows("/", new Map([read("/", ["etc"], ["swapfile"])]), new Set(), words);
    expect(rows.map((row) => row.kind === "folder" || row.kind === "file" ? [row.id, row.at, row.of] : null)).toEqual([["/etc", 1, 2], ["/swapfile", 2, 2]]);
  });

  it("knows a root asked for as ~ by the folder the PC found", () => {
    const [, home] = read("/home/a", ["work"], []);
    expect(folderRows("~", new Map([["~", home]]), new Set(), words).map((row) => row.id)).toEqual(["/home/a/work"]);
  });

  it("says a folder is empty, cut short or refused in the folder's own place", () => {
    const folders = new Map<string, FolderRead>([read("/w", ["big", "none", "shut"], []), read("/w/none", [], []), read("/w/big", ["a"], ["b"], true), ["/w/shut", { state: "failed", why: "no" }]]);
    expect(drawn(folderRows("/w", folders, new Set(["/w/big", "/w/none", "/w/shut"]), words))).toEqual([
      "v big", "  > a", "  b", "  (first 2)", "v none", "  (Nothing here)", "v shut", "  (no)",
    ]);
  });

  it("puts the field for a new folder's name first in the folder it goes to", () => {
    const folders = new Map([read("/w", ["src"], ["a"]), read("/w/src", [], [])]);
    expect(drawn(folderRows("/w", folders, new Set(["/w/src"]), words, "/w/src"))).toEqual(["v src", "  [new]", "a"]);
    expect(drawn(folderRows("/w", folders, new Set(), words, "/w"))).toEqual(["[new]", "> src", "a"]);
  });
});

describe("a flat list of paths as rows", () => {
  it("orders folders before files and numbers as people do", () => {
    expect(["b.md", "a/z.md", "a10.md", "a2.md", "a/b/c.md"].sort(comparePaths)).toEqual(["a/b/c.md", "a/z.md", "a2.md", "a10.md", "b.md"]);
  });

  it("draws folders that hold one folder as one row, open until shut", () => {
    const paths = ["src/lib/a.ts", "src/lib/b.ts", "README.md"];
    expect(drawn(pathRows("/w", paths, new Set()))).toEqual(["v src/lib", "  a.ts", "  b.ts", "README.md"]);
    expect(drawn(pathRows("/w", paths, new Set(["/w/src/lib"])))).toEqual(["> src/lib", "README.md"]);
    expect(pathRows("/w", paths, new Set()).map((row) => row.id)).toEqual(["/w/src/lib", "/w/src/lib/a.ts", "/w/src/lib/b.ts", "/w/README.md"]);
  });
});

describe("the keys of the tree", () => {
  const folders = new Map([read("/w", ["src"], ["a", "b"]), read("/w/src", [], [])]);
  const rows = folderRows("/w", folders, new Set(["/w/src"]), words); // src, (Nothing here), a, b
  it("steps over a line that is no entry", () => {
    expect(treeStep(rows, 0, "ArrowDown", 5)).toBe(2);
    expect(treeStep(rows, 2, "ArrowUp", 5)).toBe(0);
    expect(treeStep(rows, 0, "End", 5)).toBe(3);
    expect(treeStep(rows, 3, "Home", 5)).toBe(0);
    expect(treeStep(rows, 0, "PageDown", 1)).toBe(2);
    expect(treeStep(rows, 3, "PageUp", 9)).toBe(0);
    expect(treeStep(rows, 3, "ArrowDown", 5)).toBeNull();
  });
  it("opens and shuts with the side arrows, and goes in and out", () => {
    const nested = folderRows("/w", new Map([read("/w", ["src"], []), read("/w/src", [], ["x"])]), new Set(["/w/src"]), words);
    expect(treeStep(nested, 0, "ArrowRight", 5)).toBe(1);
    expect(treeStep(nested, 1, "ArrowLeft", 5)).toBe(0);
    expect(treeStep(nested, 0, "ArrowLeft", 5)).toBe("turn");
    expect(treeStep(nested, 1, "ArrowRight", 5)).toBeNull();
    expect(treeStep(folderRows("/w", folders, new Set(), words), 0, "ArrowRight", 5)).toBe("turn");
    // an open folder with nothing in it leads nowhere
    expect(treeStep(rows, 0, "ArrowRight", 5)).toBeNull();
  });
});

it("tells a folder from one whose name starts alike", () => {
  expect(isUnder("/w/a", "/w/a/b")).toBe(true);
  expect(isUnder("/w/a", "/w/a")).toBe(true);
  expect(isUnder("/w/a", "/w/ab")).toBe(false);
  expect(isUnder("/", "/w")).toBe(true);
});

it("folds Hangul typed whole and stored in parts to one text", () => {
  expect(foldText("한글.MD".normalize("NFD"))).toBe("한글.md");
});
