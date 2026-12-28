import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processStartedAt } from "../../platform/process-start.ts";
import { heldSessionIds, omoCandidates, omoHeldRecord, omoSessionFolder } from "./omo.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "omo-looks-"))), running: Bun.Subprocess[] = [];
afterAll(() => { for (const one of running) one.kill(); rmSync(home, { recursive: true, force: true }); });
let n = 0, folder = "", dir = "";
beforeEach(() => { folder = join(home, "work", String(++n)); dir = join(home, ".omo", "agent", "sessions", omoSessionFolder(folder)); mkdirSync(folder, { recursive: true }); mkdirSync(join(dir, "session-holders"), { recursive: true }); });

const program = (): number => { const child = Bun.spawn(["sleep", "600"], { cwd: folder, stdin: "ignore", stdout: "ignore", stderr: "ignore", env: { HOME: home } }); running.push(child); return child.pid; };
const note = (pid: number, id: string, started = processStartedAt(pid)!): void => {
  mkdirSync(join(dir, "session-holders", id), { recursive: true });
  writeFileSync(join(dir, "session-holders", id, `${pid}.json`), JSON.stringify({ pid, bootAtMs: 0, processStartedAtMs: Math.floor(started / 1_000) * 1_000, cwd: folder }));
};
const letGo = (pid: number, id: string): void => rmSync(join(dir, "session-holders", id, `${pid}.json`));
const record = (id: string): string => { const path = join(dir, `2026-12-28T01-00-00-000Z_${id}.jsonl`); writeFileSync(path, `${JSON.stringify({ type: "session", id, cwd: folder, timestamp: "2026-12-28T01:00:00Z" })}\n`); return path; };
const held = (pid: number, cwd?: string): string[] => heldSessionIds(dir, pid, processStartedAt(pid), cwd, undefined, undefined, true);
/** As the list asks for it, and as whoever is to write to it does. */
const glanced = (pid: number) => omoHeldRecord(folder, [{ pid, argv: ["omo"] }], home, true), sure = (pid: number) => omoHeldRecord(folder, [{ pid, argv: ["omo"] }], home);
const shown = (pid: number) => { const seen = glanced(pid); expect(seen).toEqual(sure(pid)); return seen; };

it("tells at once the session that an OmO holds now, after each way to another one", () => {
  const pid = program(), first = record("a");
  expect(shown(pid)).toBeUndefined();
  // its first one, though nobody had noted anything a moment ago
  note(pid, "a");
  expect(shown(pid)).toBe(first);
  // /new: the next one is noted before this one goes, and has no file yet
  note(pid, "b");
  letGo(pid, "a");
  expect(shown(pid)).toEqual({ begun: join(dir, "0000-00-00T00-00-00-000Z_b.jsonl") });
  const second = record("b");
  expect(shown(pid)).toBe(second);
  // back to the first, as a resume does, and on to a copy of it, as a fork does
  letGo(pid, "b");
  note(pid, "a");
  expect(shown(pid)).toBe(first);
  const third = record("c");
  letGo(pid, "a");
  note(pid, "c");
  expect(shown(pid)).toBe(third);
  letGo(pid, "c");
  expect(shown(pid)).toBeUndefined();
});

it("does not decide between two sessions that it holds at once", () => {
  const pid = program(), first = record("a");
  record("b");
  note(pid, "a");
  expect(shown(pid)).toBe(first);
  // a new session: seen at once
  note(pid, "b");
  expect(glanced(pid)).toBeUndefined();
  letGo(pid, "b");
  expect(shown(pid)).toBe(first);
  // one that has its folder already: whoever is to write to it sees it at once
  note(pid, "b");
  expect(sure(pid)).toBeUndefined();
  letGo(pid, "a");
  expect(shown(pid)).toBe(join(dir, "2026-12-28T01-00-00-000Z_b.jsonl"));
});

it("lets the list of names count for a second at most", () => {
  const pid = program(), first = record("a"), later = Date.now() + 60_000;
  record("b");
  mkdirSync(join(dir, "session-holders", "b"));
  note(pid, "a");
  let at = 2_000_000;
  using _date = spyOn(Date, "now").mockImplementation(() => later);
  using _clock = spyOn(performance, "now").mockImplementation(() => at);
  expect(shown(pid)).toBe(first);
  // no new folder tells of this one
  note(pid, "b");
  at += 1_000;
  expect(shown(pid)).toBeUndefined();
});

it("gives nothing that an earlier process of the same number had noted", () => {
  const pid = program();
  note(pid, "old", processStartedAt(pid)! - 60_000);
  expect(held(pid)).toEqual([]);
  note(pid, "own");
  expect(held(pid)).toEqual(["own"]);
});

it("asks a folder of many sessions once for all the processes there, and each process for its own record alone", () => {
  for (let i = 0; i < 300; i++) mkdirSync(join(dir, "session-holders", `left-${i}`));
  const pids = [program(), program(), program()], others = [program(), program()];
  pids.forEach((pid, i) => { note(pid, `s${i}`); });
  // long after the last change of the folder, and all in one moment
  const later = Date.now() + 60_000;
  using _date = spyOn(Date, "now").mockImplementation(() => later);
  using _clock = spyOn(performance, "now").mockImplementation(() => 1_000_000);
  using lists = spyOn(fs, "readdirSync");
  using reads = spyOn(fs, "readFileSync");
  for (let round = 0; round < 5; round++) {
    pids.forEach((pid, i) => { expect(held(pid)).toEqual([`s${i}`]); });
    // one that is no OmO by its name, as every shell in a pane, is no reason to look again
    for (const pid of others) expect(held(pid, folder)).toEqual([]);
  }
  expect(lists.mock.calls.filter(([path]) => String(path).startsWith(dir)).length).toBeLessThan(2 * 304);
  expect(reads.mock.calls.filter(([path]) => String(path).startsWith(dir)).length).toBe(15);
});

it("finds a record where it lies now, though a folder on the way there was moved", () => {
  const real = join(home, `store-${n}`), pid = program();
  rmSync(dir, { recursive: true });
  mkdirSync(join(real, "session-holders"), { recursive: true });
  fs.symlinkSync(real, dir);
  // the store is the place it leads to
  const file = record("a"), name = file.slice(dir.length);
  note(pid, "a");
  const root = join(home, ".omo", "agent", "sessions");
  expect(omoCandidates(folder, home).files.map(({ path }) => path)).toEqual([]);
  rmSync(dir);
  fs.renameSync(real, dir);
  expect(shown(pid)).toBe(join(root, omoSessionFolder(folder), name));
  expect(omoCandidates(folder, home).files.map(({ path }) => path)).toEqual([join(dir, name)]);
});
