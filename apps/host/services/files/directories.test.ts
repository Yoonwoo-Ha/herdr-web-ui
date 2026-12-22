import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDirectories, MAX_DIRECTORY_ENTRIES } from "./directories.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "ovis-test-listing-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it("lists the first files by name of a folder that holds more than a listing takes, in whatever order the disk gives them", () => {
  const names = Array.from({ length: MAX_DIRECTORY_ENTRIES + 200 }, (_, index) => `file-${String(index).padStart(4, "0")}.txt`);
  for (const name of names) writeFileSync(join(root, name), "x");
  const listing = listDirectories(root, false, true)!;
  expect(listing.files!.map((file) => file.name)).toEqual(names.slice(0, MAX_DIRECTORY_ENTRIES));
  expect(listing.truncated).toBe(true);
});
