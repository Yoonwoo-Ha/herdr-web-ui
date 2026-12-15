import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SwitchMarks } from "./codex-switch-marks.ts";

describe("local patch 15: SwitchMarks", () => {
  const folders: string[] = [];
  afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
  const file = () => { const folder = mkdtempSync(join(tmpdir(), "ovis-switch-marks-")); folders.push(folder); return join(folder, "codex-switches.json"); };
  const live = new Map<number, number>([[41, 900], [42, 900]]);
  const startOf = (pid: number) => live.get(pid) ?? null;
  const W = { thread: "01a2a000-0000-7000-8000-000000000001", time: 1_797_000_020 };

  it("reads back what it saved, for that very process of that boot alone", () => {
    const path = file();
    const marks = new SwitchMarks(path, () => "boot-1", startOf);
    marks.spend("t1", 41, 900);
    marks.markStale("t2", 42, 900, W);
    const again = new SwitchMarks(path, () => "boot-1", startOf);
    expect([again.spent("t1", 41, 900), again.stale("t2", 42, 900, W)]).toEqual([true, true]);
    // the pid given to another start, another terminal, a reboot: none of it
    expect([again.spent("t1", 41, 1900), again.spent("t9", 41, 900)]).toEqual([false, false]);
    const rebooted = new SwitchMarks(path, () => "boot-2", startOf);
    expect([rebooted.spent("t1", 41, 900), rebooted.stale("t2", 42, 900, W)]).toEqual([false, false]);
  });

  it("tells a stale word without changing anything, and lifts it only for a newer report bound", () => {
    const path = file();
    const marks = new SwitchMarks(path, () => "boot-1", startOf);
    marks.markStale("t2", 42, 900, { ...W, time: 40 });
    const before = readFileSync(path, "utf8");
    // the word marked, and an earlier one read late: stale, and nothing written
    expect([marks.stale("t2", 42, 900, { ...W, time: 40 }), marks.stale("t2", 42, 900, { ...W, time: 20 })]).toEqual([true, true]);
    // a newer word asked about is not stale, but asking lifts nothing
    expect(marks.stale("t2", 42, 900, { ...W, time: 90 })).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(before);
    // lifting by an earlier word changes nothing; by a newer one, the mark goes, on disk too
    marks.accept("t2", 42, 900, { ...W, time: 20 });
    expect(new SwitchMarks(path, () => "boot-1", startOf).stale("t2", 42, 900, { ...W, time: 40 })).toBe(true);
    marks.accept("t2", 42, 900, { ...W, time: 90 });
    const disk = (JSON.parse(readFileSync(path, "utf8")) as { stale: unknown; bound: { time: number } }[])[0]!;
    expect([disk.stale, disk.bound.time]).toEqual([null, 90]);
    // the earlier word is still none: written before the report bound
    expect(new SwitchMarks(path, () => "boot-1", startOf).stale("t2", 42, 900, { ...W, time: 40 })).toBe(true);
    // another process in that terminal replaces the earlier one's mark
    marks.spend("t2", 42, 900);
    marks.spend("t2", 43, 950);
    expect((JSON.parse(readFileSync(path, "utf8")) as unknown[]).length).toBe(1);
  });

  it("takes no word written before the last report bound, kept across a reload, until a later one", () => {
    const path = file();
    const marks = new SwitchMarks(path, () => "boot-1", startOf);
    const A = { thread: W.thread, time: 40 };
    const B = { thread: "01a2a000-0000-7000-8000-000000000002", time: 95 };
    marks.markStale("t3", 41, 900, A);
    marks.accept("t3", 41, 900, B);
    // the stale mark lifted by the later report bound, yet the earlier word still taken for none
    expect([marks.stale("t3", 41, 900, A), marks.stale("t3", 41, 900, B), marks.stale("t3", 41, 900, { ...A, time: 130 })]).toEqual([true, false, false]);
    const again = new SwitchMarks(path, () => "boot-1", startOf);
    expect(again.stale("t3", 41, 900, A)).toBe(true);
    // a word of the same second for another thread cannot be told later: none
    expect(again.stale("t3", 41, 900, { ...A, time: 95 })).toBe(true);
    // an earlier word accepted changes nothing; a later one becomes the last bound
    again.accept("t3", 41, 900, A);
    again.accept("t3", 41, 900, { ...A, time: 130 });
    expect([again.stale("t3", 41, 900, B), again.stale("t3", 41, 900, { ...A, time: 130 })]).toEqual([true, false]);
  });

  it("lets go of closed terminals' marks and gone processes', and keeps the rest when a runtime is replaced", () => {
    const path = file();
    const marks = new SwitchMarks(path, () => "boot-1", startOf);
    marks.spend("t1", 41, 900);
    marks.spend("t2", 42, 900);
    marks.spend("t3", 44, 900);
    // t3's process is gone: let go on any prune; with none open given, the live ones stay
    marks.prune();
    expect([marks.spent("t1", 41, 900), marks.spent("t2", 42, 900), marks.spent("t3", 44, 900)]).toEqual([true, true, false]);
    marks.prune(new Set(["t1"]));
    const again = new SwitchMarks(path, () => "boot-1", startOf);
    expect([again.spent("t1", 41, 900), again.spent("t2", 42, 900)]).toEqual([true, false]);
  });

  it("starts with no marks where no file is (a first run), and writes one on the first mark", () => {
    const path = file();
    const marks = new SwitchMarks(path, () => "boot-1", startOf);
    expect([marks.spent("t1", 41, 900), marks.stale("t2", 42, 900, W)]).toEqual([false, false]);
    marks.spend("t1", 41, 900);
    expect(new SwitchMarks(path, () => "boot-1", startOf).spent("t1", 41, 900)).toBe(true);
  });

  for (const [name, damage] of [
    ["not JSON", "{ not json"],
    ["a list with an entry in no shape written here", JSON.stringify([{ address: "t1", pid: "41" }])],
  ] as const) {
    it(`cannot tell from a damaged file (${name}), never writes over it, and saves what was marked meanwhile once it reads`, () => {
      const path = file();
      const good = new SwitchMarks(path, () => "boot-1", startOf);
      good.spend("t1", 41, 900);
      const kept = readFileSync(path, "utf8");
      writeFileSync(path, damage);
      const marks = new SwitchMarks(path, () => "boot-1", startOf);
      expect([marks.spent("t1", 41, 900), marks.stale("t1", 41, 900, W)]).toEqual([null, null]);
      // marked meanwhile: told from here, the file left as it is
      marks.markStale("t2", 42, 900, W);
      marks.prune(new Set(["t1", "t2"]));
      expect([marks.stale("t2", 42, 900, W), marks.spent("t2", 42, 900)]).toEqual([true, null]);
      expect(readFileSync(path, "utf8")).toBe(damage);
      // the file repaired: its marks and the ones made meanwhile, saved together
      writeFileSync(path, kept);
      expect([marks.spent("t1", 41, 900), marks.stale("t2", 42, 900, W)]).toEqual([true, true]);
      const again = new SwitchMarks(path, () => "boot-1", startOf);
      expect([again.spent("t1", 41, 900), again.stale("t2", 42, 900, W)]).toEqual([true, true]);
    });
  }

  it("joins what was marked while the file did not read to its marks field by field, a spent id never taking a stale word away", () => {
    const path = file();
    const good = new SwitchMarks(path, () => "boot-1", startOf);
    good.markStale("t1", 41, 900, { ...W, time: 60 });
    good.markStale("t2", 42, 900, { ...W, time: 30 });
    const kept = readFileSync(path, "utf8");
    writeFileSync(path, "{ damaged");
    const marks = new SwitchMarks(path, () => "boot-1", startOf);
    marks.spend("t1", 41, 900);
    marks.markStale("t2", 42, 900, { ...W, time: 50 });
    // while it does not read: stale only where a mark made here says so, never lifted
    expect([marks.stale("t1", 41, 900, { ...W, time: 60 }), marks.stale("t2", 42, 900, { ...W, time: 50 }), marks.stale("t2", 42, 900, { ...W, time: 70 })]).toEqual([null, true, null]);
    marks.accept("t2", 42, 900, { ...W, time: 70 });
    writeFileSync(path, kept);
    // read again: t1 keeps its stale word with the spent id, t2 the later stale word
    expect(marks.stale("t1", 41, 900, { ...W, time: 60 })).toBe(true);
    const again = new SwitchMarks(path, () => "boot-1", startOf);
    const disk = JSON.parse(readFileSync(path, "utf8")) as { address: string; spent: boolean; stale: { time: number } | null }[];
    expect(disk.map((mark) => [mark.address, mark.spent, mark.stale?.time ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([["t1", true, 60], ["t2", false, 50]]);
    expect([again.spent("t1", 41, 900), again.stale("t1", 41, 900, { ...W, time: 60 }), again.stale("t2", 42, 900, { ...W, time: 50 })]).toEqual([true, true, true]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("cannot tell from a file it may not read now, and reads it once it may", () => {
    const path = file();
    new SwitchMarks(path, () => "boot-1", startOf).spend("t1", 41, 900);
    chmodSync(path, 0o000);
    try {
      const marks = new SwitchMarks(path, () => "boot-1", startOf);
      expect(marks.spent("t1", 41, 900)).toBeNull();
      chmodSync(path, 0o600);
      expect(marks.spent("t1", 41, 900)).toBe(true);
    } finally { chmodSync(path, 0o600); }
  });
});
