import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { whileItStands } from "./file-stands.ts";

const dir = mkdtempSync(join(tmpdir(), "file-stands-"));
let now = 0;
const clock = spyOn(Date, "now").mockImplementation(() => now);
afterAll(() => { clock.mockRestore(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { now = 0; });
/** It is looked at in the very moment of its last change, and long after that. */
const justChanged = (path: string): void => { now = statSync(path).ctimeMs; }, stands = (path: string): void => { now = statSync(path).ctimeMs + 60_000; };

/** Writes it again until its stamp tells so: here that is a moment after the last change, where the clock above says a minute, and a kernel whose stamps go by its tick gives both the same one. */
const change = (path: string, text: string): void => { const at = (): bigint => statSync(path, { bigint: true }).ctimeNs, before = at(); do writeFileSync(path, text); while (at() === before); };

it("reads a file again once it was changed or is another one, and never one that stands", () => {
  const path = join(dir, "a"), known = whileItStands<string>(10);
  let reads = 0;
  const ask = (): string => known(path, () => { reads++; return readFileSync(path, "utf8"); });
  writeFileSync(path, "one");
  justChanged(path);
  // changed just now, it may change once more and look the same
  expect([ask(), ask(), reads]).toEqual(["one", "one", 2]);
  stands(path);
  expect([ask(), ask(), ask(), reads]).toEqual(["one", "one", "one", 3]);
  // of the same length, and with the time of its words set back
  const { atime, mtime } = statSync(path);
  change(path, "two");
  utimesSync(path, atime, mtime);
  stands(path);
  expect(ask()).toBe("two");
  stands(path);
  expect(ask()).toBe("two");
  writeFileSync(join(dir, "b"), "six");
  stands(join(dir, "b"));
  renameSync(join(dir, "b"), path);
  expect(ask()).toBe("six");
  rmSync(path);
  expect(ask).toThrow();
});

it("asks again for what could not be read, though the file stands", () => {
  const path = join(dir, "d"), known = whileItStands<string | null>(10);
  writeFileSync(path, "x");
  stands(path);
  expect([known(path, () => null), known(path, () => "x"), known(path, () => "not asked")]).toEqual([null, "x", "x"]);
});

it("keeps what depends on more than the file apart, and no more than so many", () => {
  const path = join(dir, "c"), known = whileItStands<string>(2);
  writeFileSync(path, "x");
  stands(path);
  let reads = 0;
  const ask = (of: string): string => known(path, () => { reads++; return `for ${of}`; }, of);
  expect([ask("one"), ask("two"), ask("one"), reads]).toEqual(["for one", "for two", "for one", 2]);
  ask("three");
  expect([ask("one"), reads]).toEqual(["for one", 4]);
});
