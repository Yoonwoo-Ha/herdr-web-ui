import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Status } from "../wire/v1.ts";
import { Ends } from "./herdr-ends.ts";

let folder: string, file: string, now: number;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "ovis-ends-")); file = join(folder, "ended.json"); now = Date.now(); });
afterEach(() => { setSystemTime(); rmSync(folder, { recursive: true, force: true }); });

/** The change that was the finish of `p`, read `seconds` after the last time, with `p` in front or another pane. herdr calls a rest right after work `completed`. */
function read(ends: Ends, change: number, status: Status, { seconds = 1, front = "p", terminal = "a", completed = false } = {}): number | undefined {
  setSystemTime(now += seconds * 1_000);
  return ends.of([{ pane: "p", terminal, change, status, completed }], front).get("p");
}
const completed = true, elsewhere = { front: "q" }, later = { seconds: 3_600 };

it("has an agent finish that herdr calls idle after its work, wherever it is, until it works again", () => {
  const ends = new Ends(null);
  expect([read(ends, 1, "idle"), read(ends, 2, "working"), read(ends, 3, "idle", { completed }), read(ends, 3, "idle", { completed, ...elsewhere }), read(ends, 4, "working")]).toEqual([undefined, undefined, 3, 3, undefined]);
  // it was taken for another agent before it ended
  expect([read(ends, 5, "blocked"), read(ends, 6, "unknown"), read(ends, 7, "idle", elsewhere)]).toEqual([undefined, undefined, 7]);
  // herdr's own word, and then somebody at its window
  expect([read(ends, 8, "working"), read(ends, 9, "done", elsewhere), read(ends, 9, "idle", { completed })]).toEqual([undefined, 9, undefined]);
});

it("has it finish once, whatever herdr says of it while it rests", () => {
  const ends = new Ends(null);
  read(ends, 1, "working");
  expect([read(ends, 2, "idle", { completed }), read(ends, 3, "unknown"), read(ends, 4, "idle"), read(ends, 5, "unknown", elsewhere), read(ends, 6, "idle", elsewhere)]).toEqual([2, 2, 2, 2, 2]);
  read(ends, 7, "working");
  expect([read(ends, 8, "done", elsewhere), read(ends, 9, "unknown", elsewhere), read(ends, 10, "idle", elsewhere)]).toEqual([8, 8, 8]);
  // one that never worked
  expect([read(ends, 1, "idle", { terminal: "b" }), read(ends, 2, "unknown", { terminal: "b" }), read(ends, 3, "idle", { terminal: "b" })]).toEqual([undefined, undefined, undefined]);
});

it("knows it after a restart of the server, and not of a herdr that was started again", () => {
  const ends = new Ends(file), again = (more = {}): number | undefined => read(new Ends(file), 2, "idle", { completed, ...elsewhere, ...more });
  read(ends, 1, "working");
  read(ends, 2, "idle", { completed });
  expect([again(), again({ terminal: "b" }), again()]).toEqual([2, undefined, undefined]);
  // the look at herdr's window that ended this one is known too
  read(ends, 3, "done", elsewhere);
  read(ends, 3, "idle", { completed });
  expect(read(new Ends(file), 3, "idle", { completed })).toBeUndefined();
});

it("has the one in front finish also where nobody read while it worked, and no other: herdr knew of those", () => {
  const ends = new Ends(null);
  expect([read(ends, 4, "idle", { completed }), read(ends, 6, "idle", { completed, ...later }), read(ends, 7, "working"), read(ends, 8, "idle", { completed, ...later, ...elsewhere })]).toEqual([4, 6, undefined, undefined]);
  // another agent there, which has not worked
  expect(read(ends, 12, "idle", later)).toBeUndefined();
});
