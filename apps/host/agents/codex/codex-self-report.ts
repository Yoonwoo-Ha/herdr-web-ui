import { readlinkSync, realpathSync } from "node:fs";
import nodePath from "node:path";
import { processStartedAt, processStartIdentity } from "../../platform/process-start.ts";
import type { ResumeWord, ResumeWordsRead } from "../../herdr-core/resume-words.ts";
import { UUID } from "./codex-transcript-parser.ts";
import { SwitchMarks } from "./codex-switch-marks.ts";

/**
 * local patch 15: what a Codex TUI reported to hc about itself (OSC 7577, Codex 0.177 on): the conversation it shows,
 * saved (`thread`); that it took its report back (`cleared`: a /new not sent in yet, an exit, a report it may not make);
 * no report of this process (`none`: started on nothing saved yet, or a Codex that reports none); `hold`, where its
 * reports are read but this one cannot be told now (a read that failed, a word in no shape Codex writes, one whose
 * author cannot be told): nothing is shown for it, neither a conversation nor an empty chat, and it is read again; or
 * `unknown`, where no report is read at all (not on herdr-core, no one Codex process): the lookup goes on as upstream's.
 */
export type SelfReport = { kind: "thread"; thread: string; time: number } | { kind: "cleared"; time: number } | { kind: "none" } | { kind: "hold"; why: HoldWhy } | { kind: "unknown" };

/**
 * Why a report holds: hc's state not read this time (`read`: changed while read, a file read that failed, the core not
 * answering), a word or state in no shape Codex or hc writes (`shape`), a word whose author cannot be told (`author`),
 * or the process it would be of not proven the same (`identity`: its start not read, or another process in its place by
 * the time the read came back). Only `read` passes for a moment; the others may hide a change.
 */
export type HoldWhy = "read" | "shape" | "author" | "identity";

/** CoreResumeWords' reasons a read of hc's state did not come back, that pass on their own */
const PASSING = new Set(["changed while read", "the state was not read", "the core named no id"]);

/** how far a process's start (to the whole second, btime) may read later than a report it made at once */
const START_SLACK_MS = 1_000;

/** the same file, as far as this PC tells: its real path, else the path as written */
function samePath(left: string, right: string): boolean {
  const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
  return left === right || real(left) === real(right);
}

/**
 * local patch 15: the file the process `pid` runs, where this PC tells it for certain: Linux's `/proc/<pid>/exe` (a
 * binary replaced since it started still names its path), else its `argv[0]` where that is absolute. Null where
 * neither tells it: Codex 0.177 closes its /proc (exe reads as nothing), and an `argv[0]` found on the PATH is a
 * bare name; the report's command is then checked for its shape alone.
 */
export function trustedExecutable(pid: number, argv0: string | null, readExe: (pid: number) => string | null = procExe): string | null {
  const exe = readExe(pid);
  if (exe !== null && nodePath.isAbsolute(exe)) return exe.replace(/ \(deleted\)$/u, "");
  return argv0 !== null && nodePath.isAbsolute(argv0) ? argv0 : null;
}

function procExe(pid: number): string | null {
  if (process.platform !== "linux") return null;
  try { return readlinkSync(`/proc/${pid}/exe`) || null; } catch { return null; }
}

/**
 * local patch 15: the thread a Codex's own report opens (terminal_resume.rs, 0.177.4): its executable as an absolute
 * path, the very file the process runs (`executable`, trustedExecutable; unchecked where null), then `resume <thread>` and at
 * most `--no-daemon`. Null for any other command: one Ovis wrote, a wrapper, another program.
 */
export function codexReportedThread(argv: readonly string[], executable: string | null): string | null {
  const [program, verb, thread, ...rest] = argv;
  if (program === undefined || !nodePath.isAbsolute(program) || nodePath.basename(program) !== "codex") return null;
  if (verb !== "resume" || thread === undefined || !UUID.test(thread) || rest.length > 1 || (rest.length === 1 && rest[0] !== "--no-daemon")) return null;
  if (executable !== null && !samePath(program, executable)) return null;
  return thread.toLowerCase();
}

/**
 * local patch 15: the report of the Codex process `pid` (started at `startTicks` after boot, `startedAtMs` on the wall
 * clock, running `executable`) among a terminal's words (null: in no shape read here). A command must name that very
 * process (its pid and start): one of an earlier process the pid was given to again is none, and it must be Codex's own
 * resume command (codexReportedThread). A clear names none: it is this process's only where it was made once it ran
 * (hc keeps one word per pid). A word Ovis wrote itself (`ovisWrote`, resume-ledger.ts) is no report of Codex's; one
 * whose author cannot be told counts where it is a clear, which shows no earlier conversation, and holds as a command.
 */
export function selfReportOf(words: readonly ResumeWord[] | null, pid: number, startTicks: number | null, startedAtMs: number | null,
  ovisWrote: (word: ResumeWord) => boolean | null = () => false, executable: string | null = null): SelfReport {
  if (startTicks === null || startedAtMs === null) return { kind: "hold", why: "identity" };
  if (words === null) return { kind: "hold", why: "shape" };
  const word = words.find((entry) => entry.pid === pid);
  if (word === undefined) return { kind: "none" };
  const ours = ovisWrote(word);
  if (ours === true) return { kind: "none" };
  if (word.record === null) return word.time * 1000 >= startedAtMs - START_SLACK_MS ? { kind: "cleared", time: word.time } : { kind: "none" };
  if (word.record.ownerPid !== pid || word.record.ownerStart !== startTicks) return { kind: "none" };
  if (ours === null) return { kind: "hold", why: "author" };
  const thread = codexReportedThread(word.record.argv, executable);
  return thread === null ? { kind: "hold", why: "shape" } : { kind: "thread", thread, time: word.time };
}

/** where Codex's reports are read from (runtime.ts), and Ovis's own words (resume-ledger.ts); null off herdr-core */
export interface SelfReportSource {
  read: () => Promise<ResumeWordsRead>;
  ovisWrote: (address: string, word: ResumeWord, start: number | null) => boolean | null;
  /** the switches seen, kept in Ovis's state folder (codex-switch-marks.ts); kept in memory alone where none is given */
  marks?: SwitchMarks | undefined;
}

/**
 * The last clear read for each pane's Codex process, from the source it was read from: a read that fails keeps a clear
 * (no earlier conversation comes back), never a conversation, and only for that very process of that very runtime.
 */
const lastClear = new Map<string, { pid: number; start: number; time: number; source: SelfReportSource }>();

/**
 * local patch 15: the report of the one Codex process in front of the pane `paneId` (its hc terminal address), read now.
 * A read that fails holds, but for a clear read before for that process: a conversation it reported is not trusted
 * past a read that could have told it changed.
 */
export async function codexSelfReport(paneId: string, codexProcesses: readonly { pid: number; argv?: readonly string[] }[], source: SelfReportSource | null): Promise<SelfReport> {
  if (source === null || codexProcesses.length !== 1) return { kind: "unknown" };
  const { pid, argv = [] } = codexProcesses[0]!;
  const start = processStartIdentity(pid);
  // where reports are read, a process whose start cannot be read is not proven the one any report or binding was of
  if (start === null) return { kind: "hold", why: "identity" };
  const read = await source.read();
  let report: SelfReport = read.kind === "read"
    ? selfReportOf(read.words(paneId), pid, start, processStartedAt(pid), (word) => source.ovisWrote(paneId, word, start), trustedExecutable(pid, argv[0] ?? null))
    : { kind: "hold", why: PASSING.has(read.why) ? "read" : "shape" };
  // the read waits: a process put in that pid's place meanwhile is not the one it was read for
  if (processStartIdentity(pid) !== start) report = { kind: "hold", why: "identity" };
  const known = lastClear.get(paneId);
  if (report.kind === "hold") {
    return report.why === "read" && known !== undefined && known.pid === pid && known.start === start && known.source === source ? { kind: "cleared", time: known.time } : report;
  }
  if (report.kind === "cleared") lastClear.set(paneId, { pid, start, time: report.time, source });
  else lastClear.delete(paneId);
  return report;
}

/**
 * a pane's conversation as last confirmed for its Codex process: by the process's own report (`time`, its word's), or the
 * thread its command line resumed; `readAt`, the last read of hc's state that came back and confirmed it
 */
export interface ConfirmedBinding { pid: number; start: number; thread: string; via: "report" | "argv"; time?: number; readAt: number }

/** how long reads of hc's state that do not come back keep a binding: a write in progress passes in well under it */
export const READ_GRACE_MS = 30_000;

/**
 * Each pane's confirmed conversation, for that process of that runtime alone: kept through a read of hc's state that did
 * not come back, never through a word that may tell a change (codex.ts selfReportedConversation).
 */
const confirmed = new Map<string, ConfirmedBinding & { source: SelfReportSource }>();

/**
 * What each pane's process left, by a switch seen: its command line's resume id (a report of its own, a clear, a new
 * session's start screen, another conversation on screen) and the report of its own its screen showed left behind.
 * hc keeps the reports, and the source's SwitchMarks keep the rest across a restart of Ovis.
 */
const memoryMarks = new SwitchMarks(null);

/**
 * One decision of a pane's conversation: the pane's count of state changes when it began. Every change of the pane's
 * state (a binding confirmed or let go, a stale mark, a spent id, a report accepted) is made through it, and only while
 * no other change was made since: a decision that began earlier and waited (on the screen, the store, a process) makes
 * none over a later one's, and shows nothing; the next read decides again. Changes that change nothing count none.
 */
export interface Decision { readonly pane: string; changes: number }

/** each pane's count of state changes; never lowered while the pane is open, so an earlier decision's count never comes back */
const changes = new Map<string, number>();

export function beginDecision(paneId: string): Decision {
  return { pane: paneId, changes: changes.get(paneId) ?? 0 };
}

/**
 * A switch seen for the pane: a clear of its process (/new, an exit) or another conversation or a new session on its
 * screen. Each one seen the first time ends every decision begun before it, whatever state it changes (none, with the
 * id spent already and nothing bound, or right after a restart): what such a decision read is from before the switch.
 * The same switch seen again (a clear word read on each poll) ends nothing more.
 */
const observed = new Map<string, string>();

export function observeSwitch(decision: Decision, key: string): void {
  if (observed.get(decision.pane) === key) return;
  observed.set(decision.pane, key);
  const current = decisionCurrent(decision);
  const next = (changes.get(decision.pane) ?? 0) + 1;
  changes.set(decision.pane, next);
  // the decision that saw it goes on if nothing overtook it; one already overtaken stays so
  if (current) decision.changes = next;
}

/** whether no other change was made since `decision` began (or since its own last change) */
export function decisionCurrent(decision: Decision): boolean {
  return (changes.get(decision.pane) ?? 0) === decision.changes;
}

/** `change` made for `decision` while it is current; false: another decision changed the pane's state since, nothing made */
function changeFor(decision: Decision, change: () => boolean): boolean {
  if (!decisionCurrent(decision)) return false;
  if (change()) { decision.changes += 1; changes.set(decision.pane, decision.changes); }
  return true;
}
const marksOf = (source: SelfReportSource) => source.marks ?? memoryMarks;

export function staleReport(decision: Decision, pid: number, start: number, report: { thread: string; time: number }, source: SelfReportSource): boolean {
  return changeFor(decision, () => marksOf(source).markStale(decision.pane, pid, start, report));
}

/** whether that process's report is stale, changing nothing; null: the kept marks do not read, so it cannot be told */
export function reportStale(paneId: string, pid: number, start: number, report: { thread: string; time: number }, source: SelfReportSource): boolean | null {
  return marksOf(source).stale(paneId, pid, start, report);
}

/**
 * a report the pane has bound now (codex.ts, once the binding is made): the last one bound, which no earlier word
 * replaces, and it lifts a stale mark it is newer than
 */
export function acceptReport(decision: Decision, pid: number, start: number, report: { thread: string; time: number }, source: SelfReportSource): boolean {
  return changeFor(decision, () => marksOf(source).accept(decision.pane, pid, start, report));
}

export function confirmedBinding(paneId: string, pid: number, start: number, source: SelfReportSource): ConfirmedBinding | null {
  const kept = confirmed.get(paneId);
  return kept !== undefined && kept.pid === pid && kept.start === start && kept.source === source ? kept : null;
}

/** the thread another pane's binding confirmed for its process now (`front`: that pane's one Codex, pid and start), if any */
export function confirmedThreadOf(paneId: string, front: { pid: number; start: number } | null): string | null {
  const kept = confirmed.get(paneId);
  return kept !== undefined && front !== null && kept.pid === front.pid && kept.start === front.start ? kept.thread : null;
}

export function confirmBinding(decision: Decision, binding: ConfirmedBinding, source: SelfReportSource): boolean {
  return changeFor(decision, () => {
    const before = confirmed.get(decision.pane);
    confirmed.set(decision.pane, { ...binding, source });
    return before === undefined || before.source !== source || JSON.stringify({ ...before, source: 0, readAt: 0 }) !== JSON.stringify({ ...binding, source: 0, readAt: 0 });
  });
}

export function releaseBinding(decision: Decision): boolean {
  return changeFor(decision, () => confirmed.delete(decision.pane));
}

export function spendResumeArgv(decision: Decision, pid: number, start: number, source: SelfReportSource): boolean {
  return changeFor(decision, () => marksOf(source).spend(decision.pane, pid, start));
}

/** whether that process's command line id is spent; null: the kept marks do not read, so it cannot be told */
export function resumeArgvSpent(paneId: string, pid: number, start: number, source: SelfReportSource): boolean | null {
  return marksOf(source).spent(paneId, pid, start);
}

/**
 * local patch 15: forget what was read for panes no longer open (`open`; none given: a runtime replaced, or a restart in
 * a test, which forgets every read). The source's kept marks let go of closed panes' and gone processes' alone.
 */
/** local patch 15: the source this PC's herdr-core runtime serves (index.ts herdrCoreAgents.selfReports), null while none runs */
let served: SelfReportSource | null = null;

/** local patch 15: where a Codex's own resume report is read from: this PC's served herdr-core only */
export function selfReportSource(): SelfReportSource | null {
  return served;
}

/** local patch 15: the runtime's start serves a source, its stop none: what was told of each pane goes with it */
export function serveSelfReports(source: SelfReportSource | null): void {
  served = source;
  if (source === null) forgetSelfReports();
}

export function forgetSelfReports(open?: ReadonlySet<string>, source?: SelfReportSource | null): void {
  const still = open ?? new Set<string>();
  for (const map of [lastClear, confirmed]) for (const pane of [...map.keys()]) if (!still.has(pane)) map.delete(pane);
  // a closed pane's count goes with it; an open one's is never lowered
  if (open !== undefined) for (const map of [changes, observed]) for (const pane of [...map.keys()]) if (!open.has(pane)) map.delete(pane);
  if (open === undefined) observed.clear();
  if (open === undefined) memoryMarks.forget(); else memoryMarks.prune(open);
  source?.marks?.prune(open);
}
