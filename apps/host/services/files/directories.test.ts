import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directoryListing, listDirectories, MAX_DIRECTORY_ENTRIES } from "./directories.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ovis-test-listing-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

// file-10 comes before file-2 on a disk that answers by name (NTFS), and no disk answers in the order of the numbers
const made = (count: number): string[] => Array.from({ length: count }, (_, index) => `file-${(index * 7) % count}.txt`);

it.each([MAX_DIRECTORY_ENTRIES + 201, 5 * MAX_DIRECTORY_ENTRIES + 1])("lists the first files by name of a folder of %p, in whatever order the disk gives them", (count) => {
  for (const name of made(count)) writeFileSync(join(root, name), "x");
  const listing = listDirectories(root, false, true)!;
  expect(listing.files!.map((file) => file.name)).toEqual(Array.from({ length: MAX_DIRECTORY_ENTRIES }, (_, index) => `file-${index}.txt`));
  expect(listing.truncated).toBe(true);
});

it("says nothing was cut of a folder that holds just what a listing takes", () => {
  for (const name of made(MAX_DIRECTORY_ENTRIES)) writeFileSync(join(root, name), "x");
  const listing = listDirectories(root, false, true)!;
  expect([listing.files!.length, listing.truncated]).toEqual([MAX_DIRECTORY_ENTRIES, false]);
});

it("keeps one order for names that differ only in case or accent", () => {
  const listed = (names: string[]) => {
    const { directories, files } = directoryListing("/w", "/", [...names], names.map((name) => ({ name, size: 1 })));
    return [directories, files!.map((file) => file.name)];
  };
  const names = ["b", "a", "A", "\u00e9", "e", "E"];
  expect(listed(names)).toEqual(listed(names.toReversed()));
  expect(listed(names)[0]).toEqual(["A", "a", "b", "E", "e", "\u00e9"]);
});
