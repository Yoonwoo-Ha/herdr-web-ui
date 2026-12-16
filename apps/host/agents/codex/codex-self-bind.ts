/**
 * local patch 15: a Codex chat bound by what its TUI says of itself (its OSC 7577 resume report, codex-self-report.ts)
 * or by the thread its command line resumed, and a new session told by that report. Kept out of codex.ts, which hands in
 * the store readers it owns (useSelfBindStore), so nothing here imports it back.
 */
import { Database } from "bun:sqlite";
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { processStartedAt, processStartIdentity, processStartLowerBound } from "../../platform/process-start.ts";
import { paneRead, sessionSnapshot } from "../../herdr/client.ts";
import { codexFooterContextLeft, codexStartScreenUnusedBelowHeader, codexStartScreenUnused } from "../common/start-screen.ts";
import { beginDecision, observeSwitch, codexSelfReport, confirmBinding, confirmedBinding, confirmedThreadOf, forgetSelfReports, acceptReport, READ_GRACE_MS, releaseBinding, reportStale, resumeArgvSpent, selfReportOf, spendResumeArgv, staleReport, trustedExecutable, selfReportSource, type SelfReport, type SelfReportSource } from "./codex-self-report.ts";
import { heldThreadIds } from "./codex-held-threads.ts";
import { rolloutHeader, storedCwdCondition, storeRolloutPath, codexRolloutPath } from "./codex-rollout-paths.ts";
import { openCodexStore, certainProcessCodexHome, codexStoreIdentity, interactive, runningStoreServers } from "./codex-home.ts";
import { codexProcessesOf } from "./codex-processes.ts";
import { resumedThread } from "./codex-resume-argv.ts";

/** what codex.ts reads its store with, handed in as it loads */
export interface SelfBindStore {
  rolloutThread(path: string): string | null;
  loadedRollouts(home: string): Promise<ReadonlyMap<string, unknown> | null>;
  codexHistoryTail(path: string, budget: number, home?: string): string;
  /** codex.ts matchCodexTranscript: which of `candidates` the screen shows for certain, only to let a binding go (screenVerdict) */
  shownOf(screen: string, candidates: { path: string; text: string }[]): string | null;
  newerThreads(db: Database, cwd: string, since: number, except: string | null, paneId: string, home: string, firsts?: Map<string, string>): string[];
  theirs(rollouts: string[], paneId: string, claimed?: ReadonlySet<string>): string[];
  claimedByOtherPanes(paneId: string, cwd: string, threads: string[], own: string[], firsts: ReadonlyMap<string, string>, home: string, sessionPanes?: HerdrPane[]): Promise<Set<string>>;
}
let store: SelfBindStore | null = null;
export function useSelfBindStore(readers: SelfBindStore): void { store = readers; }
const bound = (): SelfBindStore => {
  if (store === null) throw new Error("codex.ts did not hand in its store readers");
  return store;
};

type SelfBound = { path: string; how: "inferred" };

/**
 * The history id of the conversation a Codex started in a terminal has not begun, or null unless
 * every fact says it has begun none (#1191). This server did not start it (launched-agents.ts),
 * herdr reports no session for it, and nothing was matched to it; what tells instead:
 *
 * - its screen is its start screen with nothing said yet (codexStartScreenUnused);
 * - its processes were started on no conversation: no `resume` or `fork` on their command lines,
 *   since the picker either opens shows a conversation that exists;
 * - its store holds no interactive thread of its folder with a first message, begun or written
 *   since it started (no later than its start: processStartLowerBound), so no first message of
 *   its own and no conversation it resumed and wrote to. One another pane began there since
 *   counts too: which pane's it is cannot be told here. A thread with no message yet holds no
 *   conversation, whoever made it. That store is an explicit one (`configured`), else the one
 *   its own environment names for certain (certainProcessCodexHome), on every platform.
 *
 * A start time, a home or a store that cannot be read says nothing, and then neither does this. The id
 * names the pane and its processes, never a time: a start read on macOS moves between reads.
 */
export async function codexFreshSession(paneId: string, cwds: readonly string[], configured: string | undefined, screen: string,
  report: (list: readonly { pid: number }[]) => Promise<SelfReport> = (list) => codexSelfReport(paneId, list, selfReportSource())): Promise<string | null> {
  const unused = codexStartScreenUnused(screen);
  // local patch 15: a session begun below an earlier one still on screen (a /new, also in a TUI started as `codex resume`)
  const below = !unused && codexStartScreenUnusedBelowHeader(screen);
  if (!unused && !below) return null;
  const { list, key } = await codexProcessesOf(paneId).catch(() => ({ list: [], key: "" }));
  if (key.startsWith("tmux:") || list.length === 0) return null;
  const startedOn = list.some((codex) => (codex.argv ?? []).some((word) => word === "resume" || word === "fork"));
  const fresh = `unwritten:codex:${paneId}:${key}`;
  // local patch 15: where its own report is read (herdr-core), it decides, with its live footer at a whole context (never
  // earlier output quoting it): a clear (a /new, whatever conversation is above), or none of this process yet on a start
  // screen of a TUI started on no conversation. No store is asked: another conversation of its folder is not its, and its
  // own environment (Codex 0.177 closes it) need not name its store. A saved conversation it reports is no empty chat.
  const self = await report(list);
  if (self.kind === "hold") return null;
  if (self.kind !== "unknown") {
    if (codexFooterContextLeft(screen) !== 100) return null;
    return self.kind === "cleared" || (self.kind === "none" && unused && !startedOn) ? fresh : null;
  }
  if (below || startedOn) return null;
  // Else every Codex's home must be placed for
  // certain, and the first decides: one paneCodexHome cannot place (a relative CODEX_HOME) falls
  // back to the default store, where this pane's conversation is not
  let home = configured;
  if (home === undefined) {
    const homes = await Promise.all(list.map((codex) => certainProcessCodexHome(codex.pid, codex.argv ?? [])));
    const [first] = homes;
    if (first == null || homes.some((known) => known === null)) return null;
    home = first;
  }
  const starts = list.map((codex) => processStartLowerBound(codex.pid));
  if (starts.some((started) => started === null)) return null;
  const since = Math.floor(Math.min(...(starts as number[])) / 1000) - 1;
  const store = join(home, "state_5.sqlite");
  let db: Database | undefined;
  try {
    if (statSync(store, { throwIfNoEntry: false }) !== undefined) {
      const opened = openCodexStore(home);
      db = opened.db;
      // each folder the pane names (its shell's, its foreground process's), as given and as it
      // resolves: Codex may have stored any of them
      const named = cwds.filter((cwd) => cwd.length > 0);
      if (named.length === 0) return null;
      const folders = [...new Set(named.flatMap((cwd) => {
        try { return [cwd, realpathSync(cwd)]; } catch { return [cwd]; }
      }))].map((folder) => storedCwdCondition(folder));
      const said = db.query("SELECT 1 FROM pragma_table_info('threads') WHERE name = 'first_user_message'").get() !== null ? " AND COALESCE(first_user_message, '') <> ''" : "";
      const begun = db.query<unknown, (string | number)[]>(
        `SELECT 1 FROM threads WHERE (${folders.map((folder) => folder.where).join(" OR ")}) AND archived = 0 AND agent_role IS NULL${interactive(db)}${said} AND max(COALESCE(created_at, 0), COALESCE(updated_at, 0)) >= ? LIMIT 1`,
      ).get(...folders.flatMap((folder) => folder.params), since);
      opened.settled();
      if (begun !== null) return null;
    }
  } catch { return null; }
  finally { db?.close(); }
  return fresh;
}

/** local patch 15: the rollout the store `home` keeps for the thread `thread`, null where it has none or it is another thread's (its name and header) */
function storedThreadRollout(thread: string, home: string): string | null {
  let db: Database | undefined;
  try {
    const opened = openCodexStore(home);
    db = opened.db;
    const row = db.query<{ rollout_path: string }, [string]>("SELECT rollout_path FROM threads WHERE lower(id) = ?").get(thread.toLowerCase());
    opened.settled();
    const stored = row ? storeRolloutPath(row.rollout_path, home) : null;
    const path = stored === null ? null : codexRolloutPath(stored, home);
    if (path === null) return null;
    const header = rolloutHeader(path);
    const named = typeof header?.["id"] === "string" ? header["id"].toLowerCase() : null;
    return bound().rolloutThread(path) === thread.toLowerCase() && named === thread.toLowerCase() ? path : null;
  } catch { return null; }
  finally { db?.close(); }
}

/**
 * local patch 15: what the pane's screen says of the conversation at `path`: a new session's start screen ("fresh": its
 * shape, an empty composer under the last session header, and its footer at a whole context, never the footer alone), or
 * another conversation the shared daemon holds, shown for certain ("other": a unique match no other candidate shares).
 * A screen not read, or one that matches neither for certain, says nothing (null): no binding is let go on it.
 */
async function screenVerdict(paneId: string, path: string, home: string): Promise<"fresh" | "other" | null> {
  const screen = await paneRead({ paneId, source: "recent", lines: 400, stripAnsi: true }).catch(() => null);
  if (screen === null) return null;
  if ((codexStartScreenUnused(screen.text) || codexStartScreenUnusedBelowHeader(screen.text)) && codexFooterContextLeft(screen.text) === 100) return "fresh";
  const loaded = await bound().loadedRollouts(home);
  if (loaded === null) return null;
  const others = [...new Set([...loaded.keys()].map((stored) => codexRolloutPath(stored, home) ?? stored))].filter((other) => other !== path);
  if (others.length === 0) return null;
  const candidates = [path, ...others].flatMap((candidate) => { try { return [{ path: candidate, text: bound().codexHistoryTail(candidate, 1024 * 1024, home) }]; } catch { return []; } });
  if (candidates.length !== others.length + 1) return null;
  const shown = bound().shownOf(screen.text, candidates);
  return shown !== null && shown !== path ? "other" : null;
}

/**
 * local patch 15: whether another open Codex pane holds the thread `thread`, by what tells its pane's conversation now:
 * a binding confirmed for its process, else that process's own report (one its screen showed left behind tells
 * nothing), else its command line's resume while no report of its own or switch on its screen spent it. A pane whose
 * one Codex cannot be told (several, a start not read, a word in no shape) counts by its command line, to be safe.
 */
async function threadClaimedElsewhere(paneId: string, thread: string, panes: HerdrPane[] | undefined, source: SelfReportSource): Promise<boolean> {
  const others = (panes ?? (await sessionSnapshot().catch(() => ({ panes: [] as HerdrPane[] }))).panes).filter((pane) => pane.pane_id !== paneId && pane.agent === "codex");
  if (others.length === 0) return false;
  const read = await source.read();
  for (const pane of others) {
    const { list } = await codexProcessesOf(pane.pane_id).catch(() => ({ list: [] as { pid: number; argv?: string[] }[] }));
    const argvClaims = resumedThread(list.map((codex) => codex.argv ?? [])) === thread;
    const start = list.length === 1 ? processStartIdentity(list[0]!.pid) : null;
    if (start === null) { if (argvClaims) return true; continue; }
    const { pid, argv = [] } = list[0]!;
    if (confirmedThreadOf(pane.pane_id, { pid, start }) === thread) return true;
    const theirs = read.kind === "read"
      ? selfReportOf(read.words(pane.pane_id), pid, start, processStartedAt(pid), (word) => source.ovisWrote(pane.pane_id, word, start), trustedExecutable(pid, argv[0] ?? null))
      : null;
    // a report of its own, or a clear: its command line names a conversation it left. Marks that do not read count it held
    if (theirs?.kind === "thread") { if (theirs.thread === thread && reportStale(pane.pane_id, pid, start, theirs, source) !== true) return true; continue; }
    if (theirs?.kind === "cleared") continue;
    if (argvClaims && resumeArgvSpent(pane.pane_id, pid, start, source) !== true) return true;
  }
  return false;
}

/** local patch 15: interactive conversations of the folder begun since `since` (seconds) other than `thread`, that no other pane is seen to show */
async function newerUnclaimed(paneId: string, cwd: string, home: string, since: number, thread: string, own: string, panes: HerdrPane[] | undefined): Promise<string[] | null> {
  let db: Database | undefined;
  const firsts = new Map<string, string>();
  let newer: string[];
  try {
    const opened = openCodexStore(home);
    db = opened.db;
    newer = bound().newerThreads(db, cwd, since, thread, paneId, home, firsts);
    opened.settled();
  } catch { return null; }
  finally { db?.close(); }
  if (newer.length === 0) return [];
  return bound().theirs(newer, paneId, await bound().claimedByOtherPanes(paneId, cwd, newer, [own], firsts, home, panes));
}

type SelfReported = SelfBound | null | { upstream: true; argvSpent: boolean };

/**
 * local patch 15: the conversation of a pane's one Codex on the shared daemon, by what its process reported itself (OSC
 * 7577), else by the thread its command line resumed while it reported nothing: a TUI started as `codex resume <id>`
 * reports nothing while it stays on that thread (measured on 0.177.4, messages sent and saved). Each read is held to
 * the processes it began with (`processes`): one replaced meanwhile gets none of it.
 * - its report of a thread binds that thread, and spends its command line's id: it reports every switch from now on;
 * - a clear (a /new, an exit) binds none and spends the id;
 * - a report that cannot be read this time shows the binding confirmed for that very process for READ_GRACE_MS since
 *   the last read that came back; a word in no shape or of no known author shows nothing; either way the binding is kept
 *   (a process not proven the same lets it go) so that a switch its screen shows later still leaves it stale;
 * - a switch its screen shows leaves the report read then stale: that word binds nothing again, a new one does;
 * - no report: the command line's thread, while its id is not spent, its rollout is the store's for it, no other pane
 *   holds it, no conversation of its folder began since the process did (a /new of a Codex that reports nothing,
 *   once saved), and its screen shows neither a new session's start nor another conversation for certain.
 * A switch seen on screen spends the id too. `upstream`: decide as before (no report source, or no command line id).
 */
async function selfReportedConversation(paneId: string, cwd: string, home: string, codexProcesses: readonly { pid: number; argv?: string[] }[],
  processes: string, panes: HerdrPane[] | undefined, loadedOnly = false): Promise<SelfReported> {
  const source = selfReportSource();
  // taken before anything is read: a decision another one overtook while it waited changes nothing (beginDecision)
  const decision = beginDecision(paneId);
  const self = await codexSelfReport(paneId, codexProcesses, source);
  if (self.kind === "unknown" || source === null) return { upstream: true, argvSpent: false };
  const { pid, argv = [] } = codexProcesses[0]!;
  const start = processStartIdentity(pid);
  const same = async () => start !== null && processStartIdentity(pid) === start && (await codexProcessesOf(paneId).catch(() => ({ key: "" }))).key === processes;
  const letGo = (): null => { releaseBinding(decision); return null; };
  if (start === null || !await same()) return letGo();
  const argvThread = resumedThread([argv]);
  // the last look before a binding is made, with no wait between it and the binding: another read of this pane may have
  // bound a newer report, or spent the command line's id, while this one waited
  const stillCurrent = (thread: string, via: "report" | "argv", time: number | undefined): boolean =>
    via === "report" ? time !== undefined && reportStale(paneId, pid, start, { thread, time }, source) === false : resumeArgvSpent(paneId, pid, start, source) === false;
  const bind = async (thread: string, via: "report" | "argv", readAt: number, time?: number): Promise<SelfBound | null> => {
    const path = storedThreadRollout(thread, home);
    // a store not told (untoldStoreConversation): only a thread its daemon has loaded now, and no other store's server
    // has (onlyThisStoreHolds); else which of them the TUI talks to is not told, and nothing is bound
    if (path === null || (loadedOnly && !await onlyThisStoreHolds(home, thread)) || !await same()) return letGo();
    if (!stillCurrent(thread, via, time)) return null;
    if (!confirmBinding(decision, { pid, start, thread, via, readAt, ...(time === undefined ? {} : { time }) }, source)) return null;
    // a stale mark is lifted, and the report kept as the last bound, by a binding made alone
    if (via === "report" && time !== undefined && !acceptReport(decision, pid, start, { thread, time }, source)) return null;
    return { path, how: "inferred" };
  };
  // a switch the screen tells: the id the command line resumed is spent, whatever binds next
  // a decision overtaken while it looked tells "superseded": it changed nothing, and shows nothing
  const switched = async (thread: string): Promise<"fresh" | "other" | "superseded" | null> => {
    const path = storedThreadRollout(thread, home);
    const verdict = path === null ? null : await screenVerdict(paneId, path, home);
    if (verdict !== null) observeSwitch(decision, `screen:${pid}:${start}:${verdict}:${thread}`);
    if (verdict !== null && !(spendResumeArgv(decision, pid, start, source) && releaseBinding(decision))) return "superseded";
    return verdict;
  };
  if (self.kind === "thread") {
    if (!spendResumeArgv(decision, pid, start, source)) return null;
    // a report its screen showed left behind binds nothing again, whatever the screen shows since; marks that do not read
    // cannot tell it is not that one: held
    const staleNow = reportStale(paneId, pid, start, self, source);
    // stale: a word the screen showed left, or one older than the report bound since; the binding made since stays
    if (staleNow === true) return null;
    // a report that stayed behind a switch (a /resume or /new whose report never came): the screen tells it for certain
    const seen = await switched(self.thread);
    if (seen === "superseded") return null;
    if (seen !== null) { staleReport(decision, pid, start, self, source); return null; }
    if (staleNow === null) return null;
    return bind(self.thread, "report", Date.now(), self.time);
  }
  if (self.kind === "cleared") {
    // a clear ends the decisions begun before it, though it may change nothing here
    observeSwitch(decision, `clear:${pid}:${start}:${self.time}`);
    spendResumeArgv(decision, pid, start, source);
    return letGo();
  }
  if (self.kind === "hold") {
    // the binding is kept to be told by what comes later, whatever the chat shows meanwhile
    const kept = confirmedBinding(paneId, pid, start, source);
    if (kept === null) return letGo();
    // a switch its screen shows now leaves it, and the report it stood on, stale: also past the grace, or on a word unread
    const seen = await switched(kept.thread);
    if (seen === "superseded") return null;
    if (seen !== null) {
      if (kept.via === "report" && kept.time !== undefined) staleReport(decision, pid, start, { thread: kept.thread, time: kept.time }, source);
      return null;
    }
    // shown only through reads that do not come back for a moment; a word in no shape or of no known author shows nothing
    if (self.why !== "read" || Date.now() - kept.readAt > READ_GRACE_MS) return null;
    if (kept.via === "argv" && await threadClaimedElsewhere(paneId, kept.thread, panes, source)) return letGo();
    // another read may have bound another conversation meanwhile: only the binding still confirmed is shown
    const now = confirmedBinding(paneId, pid, start, source);
    if (now === null || now.thread !== kept.thread || now.time !== kept.time) return null;
    return bind(kept.thread, kept.via, kept.readAt, kept.time);
  }
  // no report of this process
  const spentNow = argvThread === null ? false : resumeArgvSpent(paneId, pid, start, source);
  // marks that do not read cannot tell the id is not spent: no conversation by it, nor the folder's guesses
  if (spentNow === null) return letGo();
  if (argvThread === null || spentNow) { if (!releaseBinding(decision)) return null; return { upstream: true, argvSpent: argvThread !== null }; }
  const path = storedThreadRollout(argvThread, home);
  if (path === null) return letGo();
  if (await threadClaimedElsewhere(paneId, argvThread, panes, source)) return letGo();
  const startedAt = processStartedAt(pid);
  if (startedAt === null) return letGo();
  const newer = await newerUnclaimed(paneId, cwd, home, Math.floor(startedAt / 1000), argvThread, path, panes);
  if (newer === null || newer.length > 0) return letGo();
  const verdict = await switched(argvThread);
  if (verdict === "fresh" || verdict === "superseded") return null;
  if (verdict === "other") return { upstream: true, argvSpent: true };
  return bind(argvThread, "argv", Date.now());
}

/**
 * local patch 15: whether the thread `thread` is loaded, for a TUI, by `home`'s own Codex server and by no other
 * store's. A TUI whose store is not told (its /proc hidden) talks to one of the running servers, and which one is not
 * told; the thread's writer lock (heldThreadIds) tells which process loaded it. It must be held by a running Codex app
 * server (runningStoreServers) whose own store is `home`: a `codex exec` run's, a TUI's run with --no-daemon (whose
 * /proc hides it), or any other holder is no proof of a TUI's conversation; and no other store's server may hold a
 * thread of that id (a copied store, another HOME or CODEX_HOME). No server listed, a server whose store is not told,
 * or a process table not read: no.
 * A server whose home is another directory keeps this very store when its index, locks and histories are the same files
 * (codexStoreIdentity: `codex --team`'s CODEX_HOME linked into the plain store): it holds the thread for this store, and
 * its lock is this store's own, no other's. A home that shares only some of them, or whose parts do not resolve, is
 * judged by its directory as before; and the parts must still be the same files once the locks are read, or links
 * re-pointed meanwhile leave the answer untold.
 */
async function onlyThisStoreHolds(home: string, thread: string): Promise<boolean> {
  const id = thread.toLowerCase();
  const store = codexStoreIdentity(home);
  const held = (await heldThreadIds(home))?.get(id);
  if (held === undefined || held.exec) return false;
  let own: string;
  try { own = realpathSync(home); } catch { return false; }
  const servers = await runningStoreServers();
  if (servers === null || servers.length === 0) return false;
  const stores = servers.map((server) => ({ ...server, store: server.home === null ? null : codexStoreIdentity(server.home) }));
  const sameStore = (server: (typeof stores)[number]): boolean => server.home === own || (store !== null && server.store === store);
  if (!stores.some((server) => server.pid === held.pid && sameStore(server))) return false;
  for (const server of stores) {
    if (server.home === null) return false;
    if (!sameStore(server) && (await heldThreadIds(server.home))?.has(id) !== false) return false;
  }
  return codexStoreIdentity(home) === store && stores.every((server) => server.home === null || codexStoreIdentity(server.home) === server.store);
}

/** the TUIs and the files they hold, as codex.ts read them (openRollouts) */
type Found = { codexProcesses: readonly { pid: number; argv?: string[] }[]; processes: string; open: ReadonlySet<string> };
const onRemote = (found: Found): boolean => found.codexProcesses.some(({ argv = [] }) => argv.some((arg) => arg === "--remote" || arg.startsWith("--remote=")));

/**
 * local patch 15: a TUI on the shared daemon that herdr-core names no session for: the conversation it reports itself
 * (OSC 7577) or its command line resumed (selfReportedConversation). undefined where none of this applies: a file the
 * TUI holds open, or a TUI on an app server elsewhere (--remote), whose conversation is that server's.
 */
export async function selfBoundConversation(paneId: string, cwd: string, home: string, found: Found, panes: HerdrPane[] | undefined): Promise<SelfReported | undefined> {
  if (found.open.size !== 0 || onRemote(found)) return undefined;
  return selfReportedConversation(paneId, cwd, home, found.codexProcesses, found.processes, panes);
}

/**
 * local patch 15: a TUI whose store is not told (codex-home.ts paneProcessStore null: Codex 0.177 hides its environ, and
 * the shared daemon, not the TUI, holds the store's lock): only its own report or its command line's id places it, and
 * only on a thread the store's daemon has loaded now, so a thread of that id in another store is never taken for it.
 * Nothing else stands in: a file it holds, a server, the screen or the folder.
 */
export async function untoldStoreConversation(paneId: string, cwd: string, home: string, found: Found, panes: HerdrPane[] | undefined): Promise<SelfBound | null> {
  if (found.open.size !== 0 || onRemote(found)) return null;
  const decided = await selfReportedConversation(paneId, cwd, home, found.codexProcesses, found.processes, panes, true);
  return decided !== null && "upstream" in decided ? null : decided;
}

/** local patch 15: the reports and bindings of panes no longer open are let go */
export function forgetSelfBindings(open: ReadonlySet<string>): void {
  forgetSelfReports(open, selfReportSource());
}
