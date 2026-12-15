import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as nodeFs from "node:fs";
import * as processStart from "../../platform/process-start.ts";
import type { ResumeWord, ResumeWordsRead } from "../../herdr-core/resume-words.ts";
import { reportDigest, ResumeLedger } from "../resume-ledger.ts";
import { realpathSync } from "node:fs";
import { codexReportedThread, codexSelfReport, forgetSelfReports, selfReportOf, trustedExecutable, type SelfReportSource, beginDecision, decisionCurrent, observeSwitch } from "./codex-self-report.ts";

/** a Codex of a made-up pid runs no file this PC can tell: its `/proc/<pid>/exe` is not read (it may be another process's) */
const realReadlink = nodeFs.readlinkSync;
const noProcExe = () => spyOn(nodeFs, "readlinkSync").mockImplementation(((path: unknown, ...rest: unknown[]) => {
  if (/^\/proc\/\d+\/exe$/.test(String(path))) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  return (realReadlink as (...args: unknown[]) => unknown)(path, ...rest);
}) as never);

const A = "01a27054-aeb0-7bb3-82aa-edc3fe413c7c";
const B = "01a27057-dc01-7a72-bf57-2cbeeae292be";
const EXE = "/opt/codex/bin/codex";
const START = 253764450;
const STARTED_MS = 1_797_180_926_000;
const reported = (thread: string, pid = 41, start = START, time = 1_797_180_947, argv = [EXE, "resume", thread]): ResumeWord =>
  ({ pid, time, record: { ownerPid: pid, ownerStart: start, argv, cwd: "/w" } });
const cleared = (time: number, pid = 41): ResumeWord => ({ pid, time, record: null });

describe("local patch 15: selfReportOf", () => {
  it("follows Codex's own reports through the sequence measured on 0.177.4", () => {
    const of = (words: ResumeWord[]) => selfReportOf(words, 41, START, STARTED_MS);
    // started, nothing sent: no report
    expect(of([])).toEqual({ kind: "none" });
    // first message saved: its conversation, the id it was started on
    expect(of([reported(A)])).toEqual({ kind: "thread", thread: A, time: 1_797_180_947 });
    // /new: taken back at once
    expect(of([cleared(1_797_181_012)])).toEqual({ kind: "cleared", time: 1_797_181_012 });
    // the new conversation's first message, /resume of the first one, exit
    expect(of([reported(B, 41, START, 1_797_181_145)])).toEqual({ kind: "thread", thread: B, time: 1_797_181_145 });
    expect(of([reported(A, 41, START, 1_797_181_058)])).toEqual({ kind: "thread", thread: A, time: 1_797_181_058 });
    expect(of([cleared(1_797_181_163)])).toEqual({ kind: "cleared", time: 1_797_181_163 });
  });

  it("takes no report of an earlier process the pid was given to again", () => {
    // a command names its process: another start is another process
    expect(selfReportOf([reported(A, 41, START - 1)], 41, START, STARTED_MS)).toEqual({ kind: "none" });
    // a clear names none: one made before this process ran is an earlier one's
    expect(selfReportOf([cleared(STARTED_MS / 1000 - 30)], 41, START, STARTED_MS)).toEqual({ kind: "none" });
    // made as it started, within the second its start is read to
    expect(selfReportOf([cleared(STARTED_MS / 1000 - 1)], 41, START, STARTED_MS)).toEqual({ kind: "cleared", time: STARTED_MS / 1000 - 1 });
    // another process's word in the same terminal
    expect(selfReportOf([reported(A, 77)], 41, START, STARTED_MS)).toEqual({ kind: "none" });
  });

  it("leaves out a word Ovis wrote, and holds on a command whose author cannot be told", () => {
    expect(selfReportOf([reported(A)], 41, START, STARTED_MS, () => true)).toEqual({ kind: "none" });
    expect(selfReportOf([cleared(1_797_181_012)], 41, START, STARTED_MS, () => true)).toEqual({ kind: "none" });
    expect(selfReportOf([reported(A)], 41, START, STARTED_MS, () => null)).toEqual({ kind: "hold", why: "author" });
    // a clear of unknown author still shows no earlier conversation
    expect(selfReportOf([cleared(1_797_181_012)], 41, START, STARTED_MS, () => null)).toEqual({ kind: "cleared", time: 1_797_181_012 });
  });

  it("holds where the words, the start or the command cannot be read", () => {
    expect(selfReportOf(null, 41, START, STARTED_MS)).toEqual({ kind: "hold", why: "shape" });
    expect(selfReportOf([reported(A)], 41, null, STARTED_MS)).toEqual({ kind: "hold", why: "identity" });
    expect(selfReportOf([reported(A, 41, START, 1, [EXE])], 41, START, STARTED_MS)).toEqual({ kind: "hold", why: "shape" });
  });

  it("binds only Codex's own resume command, from the executable the process runs", () => {
    expect(codexReportedThread([EXE, "resume", A], EXE)).toBe(A);
    expect(codexReportedThread([EXE, "resume", A.toUpperCase(), "--no-daemon"], null)).toBe(A);
    // a command Ovis or a wrapper writes, another program, more than Codex writes, another executable
    expect(codexReportedThread(["codex", "resume", A], null)).toBeNull();
    expect(codexReportedThread(["/usr/bin/env", "CODEX_HOME=/x", EXE, "resume", A], null)).toBeNull();
    expect(codexReportedThread(["/usr/bin/claude", "--resume", A], null)).toBeNull();
    expect(codexReportedThread([EXE, "resume", A, "--model", "x"], null)).toBeNull();
    expect(codexReportedThread([EXE, "resume", "last"], null)).toBeNull();
    expect(codexReportedThread([EXE, "resume", A], "/other/bin/codex")).toBeNull();
    expect(selfReportOf([reported(A, 41, START, 1, ["codex", "resume", A])], 41, START, STARTED_MS)).toEqual({ kind: "hold", why: "shape" });
    expect(selfReportOf([reported(A)], 41, START, STARTED_MS, () => false, "/other/bin/codex")).toEqual({ kind: "hold", why: "shape" });
  });
});

describe("local patch 15: trustedExecutable", () => {
  it("takes the file /proc names, else an absolute argv[0], else none", () => {
    expect(trustedExecutable(41, "codex", () => "/real/bin/codex")).toBe("/real/bin/codex");
    // replaced on disk since it started: its path still
    expect(trustedExecutable(41, null, () => "/real/bin/codex (deleted)")).toBe("/real/bin/codex");
    // /proc closed (Codex 0.177): the absolute argv[0]; a bare name found on the PATH tells nothing
    expect(trustedExecutable(41, EXE, () => null)).toBe(EXE);
    expect(trustedExecutable(41, "codex", () => null)).toBeNull();
    expect(trustedExecutable(41, null, () => "relative/codex")).toBeNull();
  });

  it.skipIf(process.platform !== "linux")("reads a process's own file where /proc tells it, whatever its argv[0]", () => {
    expect(realpathSync(trustedExecutable(process.pid, "codex")!)).toBe(realpathSync(process.execPath));
  });
});

describe("local patch 15: codexSelfReport", () => {
  const spies: { mockRestore(): void }[] = [];
  afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); forgetSelfReports(); });
  const process = (start: number) => {
    spies.push(spyOn(processStart, "processStartIdentity").mockImplementation(() => start));
    spies.push(spyOn(processStart, "processStartedAt").mockImplementation(() => STARTED_MS));
  };
  const source = (reads: ResumeWordsRead[]): SelfReportSource => ({ read: async () => reads.shift()!, ovisWrote: () => false });
  const words = (list: ResumeWord[] | null): ResumeWordsRead => ({ kind: "read", words: () => list });
  const failed: ResumeWordsRead = { kind: "unknown", why: "changed while read" };
  const codex = [{ pid: 41, argv: [EXE] }];

  it("never keeps a conversation through a read that fails, whether or not its change was read first", async () => {
    process(START);
    spies.push(noProcExe());
    // A shown, then /new or another conversation, whose report's first read fails: not A
    const before = source([words([reported(A)]), failed, failed, words([reported(B, 41, START, 1_797_181_145)])]);
    expect(await codexSelfReport("t1n", codex, before)).toEqual({ kind: "thread", thread: A, time: 1_797_180_947 });
    expect(await codexSelfReport("t1n", codex, before)).toEqual({ kind: "hold", why: "read" });
    expect(await codexSelfReport("t1n", codex, before)).toEqual({ kind: "hold", why: "read" });
    expect(await codexSelfReport("t1n", codex, before)).toEqual({ kind: "thread", thread: B, time: 1_797_181_145 });
    // the clear read, then a read that fails: still the clear, until Codex reports again
    const after = source([words([cleared(1_797_181_012)]), failed, words([reported(B, 41, START, 1_797_181_145)]), failed]);
    expect(await codexSelfReport("t1n", codex, after)).toEqual({ kind: "cleared", time: 1_797_181_012 });
    expect(await codexSelfReport("t1n", codex, after)).toEqual({ kind: "cleared", time: 1_797_181_012 });
    expect(await codexSelfReport("t1n", codex, after)).toEqual({ kind: "thread", thread: B, time: 1_797_181_145 });
    expect(await codexSelfReport("t1n", codex, after)).toEqual({ kind: "hold", why: "read" });
    // a terminal whose words are in no shape read here: hold, not "no report"
    expect(await codexSelfReport("t1n", codex, source([words(null)]))).toEqual({ kind: "hold", why: "shape" });
  });

  it.skipIf(globalThis.process.platform !== "linux")("holds a report naming another executable than the one /proc tells, though argv[0] is a bare name", async () => {
    process(START);
    const pid = globalThis.process.pid;
    const report = (argv: string[]) => source([words([{ pid, time: 1_797_180_947, record: { ownerPid: pid, ownerStart: START, argv, cwd: "/w" } }])]);
    expect(await codexSelfReport("t1n", [{ pid, argv: ["codex"] }], report([EXE, "resume", A]))).toEqual({ kind: "hold", why: "shape" });
    // a codex path that is that very file binds
    const folder = mkdtempSync(join(tmpdir(), "ovis-exe-"));
    try {
      symlinkSync(globalThis.process.execPath, join(folder, "codex"));
      expect(await codexSelfReport("t1n", [{ pid, argv: ["codex"] }], report([join(folder, "codex"), "resume", A]))).toEqual({ kind: "thread", thread: A, time: 1_797_180_947 });
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it("applies no read to a process another took the pid of while it was read, and holds where its start cannot be read", async () => {
    let start = START;
    spies.push(spyOn(processStart, "processStartIdentity").mockImplementation(() => start));
    spies.push(spyOn(processStart, "processStartedAt").mockImplementation(() => STARTED_MS));
    spies.push(noProcExe());
    const swapped: SelfReportSource = { read: async () => { start = START + 900; return words([reported(A)]); }, ovisWrote: () => false };
    expect(await codexSelfReport("t1n", codex, swapped)).toEqual({ kind: "hold", why: "identity" });
    start = null as unknown as number;
    expect(await codexSelfReport("t1n", codex, source([words([reported(A)])]))).toEqual({ kind: "hold", why: "identity" });
  });

  it("keeps a clear only for that process of that runtime, and forgets the panes closed", async () => {
    process(START);
    spies.push(noProcExe());
    const queue: ResumeWordsRead[] = [words([cleared(1_797_181_012)])];
    const first = source(queue);
    expect(await codexSelfReport("t1n", codex, first)).toEqual({ kind: "cleared", time: 1_797_181_012 });
    // the runtime replaced: another source, the clear read from the first is not this one's
    expect(await codexSelfReport("t1n", codex, source([failed]))).toEqual({ kind: "hold", why: "read" });
    queue.push(failed);
    expect(await codexSelfReport("t1n", codex, first)).toEqual({ kind: "cleared", time: 1_797_181_012 });
    // the pane closed
    forgetSelfReports(new Set(["t2"]));
    queue.push(failed);
    expect(await codexSelfReport("t1n", codex, first)).toEqual({ kind: "hold", why: "read" });
    // the pane's Codex replaced
    const again = source([words([cleared(1_797_181_012)]), failed]);
    expect(await codexSelfReport("t1n", codex, again)).toEqual({ kind: "cleared", time: 1_797_181_012 });
    spies.splice(0).forEach((spy) => spy.mockRestore());
    process(START + 900);
    expect(await codexSelfReport("t1n", codex, again)).toEqual({ kind: "hold", why: "read" });
    // no source (not herdr-core), or more than one Codex: no report read at all
    expect(await codexSelfReport("t1n", codex, null)).toEqual({ kind: "unknown" });
    expect(await codexSelfReport("t1n", [{ pid: 41 }, { pid: 42 }], source([words([reported(A)])]))).toEqual({ kind: "unknown" });
  });
});

describe("local patch 15: ResumeLedger", () => {
  let folder: string;
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const entry = (time: number, word: ResumeWord, start = 5) => ({ address: "t1", pid: 11, start, time, clear: word.record === null, digest: reportDigest(word.record) });

  it("tells Ovis's own words after a restart, and nothing where its file cannot be read", () => {
    folder = mkdtempSync(join(tmpdir(), "ovis-ledger-"));
    const file = join(folder, "resume-reports.json");
    const ledger = new ResumeLedger(file);
    ledger.record(entry(100, reported(A, 11, 5, 100)));
    ledger.record(entry(130, cleared(130, 11)));
    // a server started again reads what the earlier one wrote: only its last word for that process
    const restarted = new ResumeLedger(file);
    expect(restarted.wrote("t1", cleared(130, 11), 5)).toBe(true);
    expect(restarted.wrote("t1", reported(A, 11, 5, 100), 5)).toBe(false);
    // the same pid in another terminal, or a later process: not Ovis's
    expect(restarted.wrote("t2", cleared(130, 11), 5)).toBe(false);
    expect(restarted.wrote("t1", cleared(130, 11), 6)).toBe(false);
    // no file yet: nothing written; a file that does not read, or one of entries with no digest: cannot be told
    expect(new ResumeLedger(join(folder, "none.json")).wrote("t1", cleared(130, 11), 5)).toBe(false);
    writeFileSync(file, JSON.stringify([{ address: "t1", pid: 11, start: 5, time: 130, clear: true }]));
    expect(new ResumeLedger(file).wrote("t1", cleared(130, 11), 5)).toBeNull();
    writeFileSync(file, "{ cut");
    const broken = new ResumeLedger(file);
    expect(broken.wrote("t1", cleared(130, 11), 5)).toBeNull();
    broken.record(entry(160, cleared(160, 11)));
    expect(broken.wrote("t1", cleared(160, 11), 5)).toBeNull();
  });

  it("tells Codex's report from Ovis's made in the same second by what it says", () => {
    folder = mkdtempSync(join(tmpdir(), "ovis-ledger-"));
    const file = join(folder, "resume-reports.json");
    // Ovis reported A; within that second Codex reported B over it, for the same process
    new ResumeLedger(file).record(entry(200, reported(A, 11, 5, 200, ["codex", "resume", A])));
    const restarted = new ResumeLedger(file);
    expect(restarted.wrote("t1", reported(B, 11, 5, 200), 5)).toBe(false);
    expect(restarted.wrote("t1", reported(A, 11, 5, 200, ["codex", "resume", A]), 5)).toBe(true);
  });
});

describe("local patch 15: a switch seen ends the decisions begun before it", () => {
  afterEach(() => forgetSelfReports());

  it("once per switch: the same clear read again ends nothing more, another does", () => {
    const first = beginDecision("t9z");
    const second = beginDecision("t9z");
    observeSwitch(second, "clear:41:900:60");
    // the one that saw it goes on; the one begun before it is over
    expect([decisionCurrent(first), decisionCurrent(second)]).toEqual([false, true]);
    // read again by a decision begun since: it goes on, and so does the one that saw it first
    const third = beginDecision("t9z");
    observeSwitch(third, "clear:41:900:60");
    expect([decisionCurrent(second), decisionCurrent(third)]).toEqual([true, true]);
    // another clear (a later /new) ends them
    const fourth = beginDecision("t9z");
    observeSwitch(fourth, "clear:41:900:120");
    expect([decisionCurrent(third), decisionCurrent(fourth)]).toEqual([false, true]);
    // seen by a decision already overtaken: still ends the others, and leaves it overtaken
    const fifth = beginDecision("t9z");
    observeSwitch(third, "screen:41:900:other:x");
    expect([decisionCurrent(third), decisionCurrent(fifth)]).toEqual([false, false]);
  });
});
