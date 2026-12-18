/**
 * local patch 31: what keeps Chat's read of a Codex conversation through the moments its screen cannot name it.
 *
 * A Codex started with no thread on its command line and no report of its own (`--yolo` turns Codex's report off) is
 * read for display only from its status line (codexDisplayRollout, upstream's fallback, kept out of what selects files
 * for prompts and command outcomes). The status line hides under a draft or an open question, and its rollout grows
 * while Codex works: each read then finds nothing and the chat drops the conversation (patch 29 only marks it).
 *
 * The binding here is the conversation the status line itself named, recorded when upstream's read succeeded through
 * it, with every fact that read proved: the pane's terminal, the Codex process (pid and start), its store, the thread,
 * its rollout (path, file, header), and the daemon's lock on it (writer and load time). While the status line cannot be
 * read, the same conversation is read again only if all of these still hold, the screen is in a passing state with no
 * other thread at the status line's place (patch 29's screenKeeps), no other pane claims the thread, and the status
 * line named it no longer than DISPLAY_BOUND_MS ago. Anything else ends it at once, and a read begun before an end
 * neither keeps nor makes one.
 *
 * Trust: this is a display binding, the weakest kind. It is read by Chat's conversation page alone; nothing that
 * answers a question, an approval, sends a message or resumes after a reboot reads it (they keep patch 15's self report
 * or command line, patch 26's and 27's own checks).
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { codexDisplayProcess, processStartIdentity } from "../agents/codex/codex-display.ts";
import { codexColumns } from "../agents/codex/codex-display-screen.ts";
import { codexDisplayStatus } from "../agents/codex/codex-display-status.ts";
import { loadedCodexView } from "../agents/codex/codex-display-store.ts";
import { codexProcessesOf } from "../agents/codex/codex-processes.ts";
import { resumedThread } from "../agents/codex/codex-resume-argv.ts";
import { rolloutHeader } from "../agents/codex/codex-rollout-paths.ts";
import { confirmedThreadOf } from "../agents/codex/codex-self-report.ts";
import { rolloutThread } from "../agents/codex/codex.ts";
import { paneRead, sessionSnapshot } from "../herdr/client.ts";
import { screenKeeps, statusLayout, statusThread, switchedFrom, threadAt, type StatusLayout } from "./codex-hold.ts";
import { forgets, forgottenSince } from "./transcript-state.ts";

/** How long, at most, a binding stands since the status line last named its thread. */
export const DISPLAY_BOUND_MS = 10 * 60_000;
/** How often, at most, another pane's claim on the thread is looked for again while the binding is read. */
const OWNERSHIP_MS = 5_000;

type Binding = {
  terminal: string; pid: number; birth: number; home: string; thread: string; path: string; ino: number; born: number; size: number;
  tail: number; writer: number; loadedAt: number; seenAt: number; ownedAt: number; layout: StatusLayout | null; forgetsAt: number;
};
const bindings = new Map<string, Binding>();

/**
 * What each pane was last seen to show, in order. Every read that sees the status line name a thread, a thread at the
 * status line's place under a draft (patch 29's layout), or a switch for certain (a slash command, a new session's
 * screen) records it as an observation, numbered by one counter for every pane and every end, so a later number is
 * always a later event. `changedAt` is the number of the last observation that named another thread than the one
 * before it, or of the last end.
 *
 * A read records, keeps or shows a binding only while what it rests on stands: for a read that saw the status line
 * name thread T at observation `at`, the pane's last observation still names T and nothing changed after `at`
 * (shownStill); for a read through the binding, nothing changed since it began (standsSince). So a later read of
 * another thread, or an end, overrides every earlier read whatever order they finish in, while reads of the same
 * thread at once leave each other standing.
 */
type Seen = { thread: string | null; layout: StatusLayout | null; changedAt: number; endedAt: number };
const seen = new Map<string, Seen>();
let order = 0;
/** the highest change a pane's record was dropped with (the map's bound): a pane with none since reads as it */
let droppedFloor = 0;

function record(paneId: string, next: Seen): void {
  seen.delete(paneId);
  seen.set(paneId, next);
  if (seen.size > 128) {
    const [oldest, dropped] = seen.entries().next().value!;
    seen.delete(oldest);
    droppedFloor = Math.max(droppedFloor, dropped.changedAt);
  }
}

/** The number of the pane's last change (an observation of another thread, or an end). */
export function displayGeneration(paneId: string): number { return seen.get(paneId)?.changedAt ?? droppedFloor; }

/** An observation that the pane shows `thread` (null: none, or a switch to one not named): its number. */
function observe(paneId: string, thread: string | null, layout: StatusLayout | null = null): number {
  const at = ++order;
  const was = seen.get(paneId);
  const changed = was === undefined || was.thread !== thread;
  record(paneId, { thread, layout: thread === null ? null : layout ?? (changed ? null : was.layout), changedAt: changed ? at : was.changedAt, endedAt: was?.endedAt ?? droppedFloor });
  return at;
}

/** Whether nothing changed in the pane after `at`. */
function standsSince(paneId: string, at: number): boolean { return displayGeneration(paneId) <= at; }

/** Whether no end came after `at` (an end overrides every read begun before it, whatever it saw after). */
function notEndedSince(paneId: string, at: number): boolean { return (seen.get(paneId)?.endedAt ?? droppedFloor) <= at; }

/** Whether the pane's last observation still names `thread`, unchanged since `at`. */
function shownStill(paneId: string, thread: string, at: number): boolean {
  const last = seen.get(paneId);
  return last !== undefined && last.thread === thread && last.changedAt <= at;
}

function end(paneId: string): null {
  bindings.delete(paneId);
  const at = ++order;
  record(paneId, { thread: null, layout: null, changedAt: at, endedAt: at });
  return null;
}

/**
 * A read saw the status line of `screen` name the conversation at `path`: its observation (observe), numbered; null
 * where the rollout names no thread.
 */
export function observeShown(paneId: string, path: string, screen: string | undefined): { thread: string; at: number } | null {
  const thread = rolloutThread(path);
  if (thread === null) return null;
  return { thread, at: observe(paneId, thread, screen === undefined ? null : statusLayout(screen, thread)) };
}

/**
 * What a screen whose status line named nothing for upstream still tells: a thread in the status line, one at its
 * place under a draft (the layout of the thread last seen), or a switch for certain. Nothing for a screen that tells
 * none of these.
 */
function observeScreen(paneId: string, screen: string): boolean {
  const shown = statusThread(screen);
  const last = seen.get(paneId);
  // a switch for certain comes first: a slash command or a new session's screen names no thread, whatever is under it
  if (last?.thread != null && switchedFrom(screen, last.thread)) { observe(paneId, typeof shown === "string" && shown !== last.thread ? shown : null); return true; }
  if (typeof shown === "string") { observe(paneId, shown, statusLayout(screen, shown)); return true; }
  if (last?.thread == null) return false;
  const under = last.layout === null ? undefined : threadAt(screen, last.layout, last.thread);
  if (typeof under === "string") { observe(paneId, under); return true; }
  if (under === null) { observe(paneId, null); return true; }
  return false;
}

/**
 * Whether the pane's binding may still be read: the last observation names its thread. A thread seen since (another
 * one's status line) leaves it no ground, whatever a screen hiding the status line shows later: the binding goes, as no
 * observation (so a read of that other thread still standing records its own), and nothing is read through it.
 */
function bindingStands(paneId: string, was: Binding): boolean {
  if (seen.get(paneId)?.thread === was.thread) return true;
  if (bindings.get(paneId) === was) bindings.delete(paneId);
  return false;
}

/** a cheap print of the rollout's last bytes up to `size`: a file written over keeps its length and header, not these */
const TAIL_BYTES = 4096;
function tailPrint(path: string, size: number): number | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const length = Math.min(size, TAIL_BYTES);
    const bytes = Buffer.alloc(length);
    if (readSync(fd, bytes, 0, length, size - length) !== length) return null;
    return Number(Bun.hash(bytes) % BigInt(Number.MAX_SAFE_INTEGER));
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

/** another pane's binding on the same thread: two panes naming one thread, neither told for certain */
function sharedWithAnother(paneId: string, thread: string): boolean {
  return [...bindings].some(([other, binding]) => other !== paneId && binding.thread === thread);
}

/** The screen as codexDisplayRollout reads it: the pane's live rows. */
async function liveScreen(pane: HerdrPane): Promise<string | null> {
  const read = await paneRead({ paneId: pane.pane_id, source: "detection", timeoutMs: 2000 }).catch(() => null);
  if (read === null || read.truncated) return null;
  const rows = pane.scroll?.viewport_rows ?? pane.grid?.rows;
  return rows ? read.text.replace(/\r?\n$/, "").split("\n").slice(-rows).join("\n") : read.text;
}

/**
 * Whether another Codex pane may hold `thread`: its own display binding, the thread its command line resumed, the
 * binding confirmed for its process (patch 15), or its status line naming it now. Every pane with a Codex process
 * counts, whatever herdr calls its agent (a Codex on its own prompt, as when it refuses a thread another TUI holds, is
 * not called codex). A pane that cannot be told (its processes or screen not read, a start not read) counts as holding
 * it: then nothing is bound.
 */
async function claimedElsewhere(paneId: string, thread: string): Promise<boolean> {
  const panes = await sessionSnapshot().then((snapshot) => snapshot.panes, () => null);
  if (panes === null) return true;
  for (const pane of panes) {
    if (pane.pane_id === paneId) continue;
    if (bindings.get(pane.pane_id)?.thread === thread) return true;
    const list = await codexProcessesOf(pane.pane_id).then((found) => found.list, () => null);
    if (list === null) { if (pane.agent === "codex") return true; continue; }
    if (list.length === 0) continue;
    if (resumedThread(list.map((codex) => codex.argv ?? [])) === thread) return true;
    const start = list.length === 1 ? processStartIdentity(list[0]!.pid) : null;
    if (start === null || confirmedThreadOf(pane.pane_id, { pid: list[0]!.pid, start }) === thread) return true;
    const screen = await liveScreen(pane);
    if (screen === null) return true;
    const status = codexDisplayStatus(screen, codexColumns(screen));
    if (status && status.main.toLowerCase() === thread) return true;
  }
  return false;
}

/**
 * Upstream's read named `path` through the status line of `screen` for the process `owner` (a single focus, not a side
 * chat), seen at observation `at` (observeShown): the binding is made, or its last sighting moved on. A read the pane
 * moved on from since (another thread seen, an end: shownStill), or whose process went while it looked, records nothing
 * and is told "stale": what it read is not shown.
 */
export async function noteStatusShown(pane: HerdrPane, owner: { pid: number; birth: number; home: string }, path: string,
  view: { writer: number; loadedAt: number }, screen: string | undefined, shown: { thread: string; at: number }, since = shown.at): Promise<"stale" | "done"> {
  const paneId = pane.pane_id;
  const { thread } = shown;
  const stands = () => shownStill(paneId, thread, shown.at) && notEndedSince(paneId, since);
  if (!stands()) return "stale";
  if (rolloutThread(path) !== thread || rolloutHeader(path)?.id !== thread) return "done";
  const was = bindings.get(paneId);
  const file = (() => { try { return statSync(path); } catch { return null; } })();
  const tail = file === null ? null : tailPrint(path, file.size);
  // the last look before it is recorded: the same thread still the last seen, the same process still in front
  const current = () => stands() && processStartIdentity(owner.pid) === owner.birth;
  if (!current()) return "stale";
  if (file === null || tail === null) { end(paneId); return "done"; }
  const now = Date.now();
  if (was !== undefined && was.terminal === pane.terminal_id && was.pid === owner.pid && was.birth === owner.birth && was.home === owner.home
    && was.thread === thread && was.path === path && was.writer === view.writer && was.loadedAt === view.loadedAt
    && file.ino === was.ino && file.birthtimeMs === was.born && file.size >= was.size) {
    if (!current()) return "stale";
    if (bindings.get(paneId) === was) Object.assign(was, { seenAt: now, size: file.size, tail });
    return "done";
  }
  const claimed = await claimedElsewhere(paneId, thread);
  // the last look after the wait: another thread seen, an end or another process meanwhile leaves this read nothing
  if (!current()) return "stale";
  if (claimed || sharedWithAnother(paneId, thread)) {
    for (const [other, binding] of [...bindings]) if (binding.thread === thread) end(other);
    end(paneId);
    return "done";
  }
  bindings.delete(paneId);
  bindings.set(paneId, {
    terminal: pane.terminal_id, ...owner, thread, path, ino: file.ino, born: file.birthtimeMs, size: file.size, tail,
    writer: view.writer, loadedAt: view.loadedAt, seenAt: now, ownedAt: now, layout: screen === undefined ? null : statusLayout(screen, thread),
    forgetsAt: forgets,
  });
  if (bindings.size > 128) bindings.delete(bindings.keys().next().value!);
  return "done";
}

export type KeptDisplay = { path: string; home: string; pid: number; birth: number; writer: number; loadedAt: number; thread: string };

/**
 * On a read whose status line named nothing: the conversation the binding holds, where every fact it stood on still
 * holds (see the module's comment); else null, and the binding ends unless the screen alone could not be read.
 */
export async function keptDisplay(pane: HerdrPane, hint: { threadId: string | null } | null | undefined, home: string | undefined,
  since: number): Promise<KeptDisplay | null> {
  const paneId = pane.pane_id;
  const was = bindings.get(paneId);
  if (was === undefined || !bindingStands(paneId, was)) {
    // no binding (yet, or none since another thread was seen), though one may be in the making (a read that saw the
    // status line, still looking): what the screen tells for certain now is observed, so that read stands only if the
    // screen still shows that thread; a screen not read, or one that tells nothing, records nothing
    if (seen.get(paneId)?.thread == null) return null;
    const screen = await liveScreen(pane);
    if (screen !== null) observeScreen(paneId, screen);
    return null;
  }
  if (!standsSince(paneId, since)) return null;
  const mine = () => bindings.get(paneId) === was && standsSince(paneId, since) && seen.get(paneId)?.thread === was.thread;
  const now = Date.now();
  if (was.terminal !== pane.terminal_id || forgottenSince(paneId, was.forgetsAt) || now - was.seenAt > DISPLAY_BOUND_MS
    || (home !== undefined && home !== was.home) || sharedWithAnother(paneId, was.thread)) return end(paneId);
  // its own report (patch 15's hint) or herdr naming another conversation, or a clear
  if (hint && hint.threadId !== was.thread) return end(paneId);
  const session = pane.agent_session;
  if (session && (session.agent !== "codex" || session.selection !== undefined || (session.kind === "id" && session.value !== was.thread))) return end(paneId);
  const owner = await codexDisplayProcess(pane, home);
  if (!mine()) return null;
  if (owner === null || owner.pid !== was.pid || owner.birth !== was.birth || owner.home !== was.home) return end(paneId);
  const screen = await liveScreen(pane);
  if (!mine() || screen === null) return null;
  // a screen that may still show it keeps it; it is no observation (only what the status line, or its place under a
  // draft, names is), so it never stands over a later sighting of another thread. One that shows otherwise is observed
  // as what it shows, and the binding goes; one that tells nothing ends it
  if (screenKeeps(screen, was.thread, was.layout) === null) {
    if (!observeScreen(paneId, screen)) return end(paneId);
    if (bindings.get(paneId) === was) bindings.delete(paneId);
    return null;
  }
  // the daemon's lock: the same writer, loaded at the same time (a daemon replaced, or the thread reloaded, ends it)
  const view = await loadedCodexView(was.home, was.thread, was.pid);
  if (!mine()) return null;
  if (view === null || view.path !== was.path || view.parent !== null || view.writer !== was.writer || view.loadedAt !== was.loadedAt) return end(paneId);
  // its rollout: the same file, only longer (an append: its last bytes as last seen still there), its header still the
  // thread's; a replaced, cut, renamed or written-over file ends it
  const file = (() => { try { return statSync(was.path); } catch { return null; } })();
  if (file === null || file.ino !== was.ino || file.birthtimeMs !== was.born || file.size < was.size || rolloutHeader(was.path)?.id !== was.thread
    || tailPrint(was.path, was.size) !== was.tail) return end(paneId);
  if (now - was.ownedAt > OWNERSHIP_MS) {
    const claimed = await claimedElsewhere(paneId, was.thread);
    if (!mine()) return null;
    if (claimed) return end(paneId);
    was.ownedAt = Date.now();
  }
  return { path: was.path, home: was.home, pid: was.pid, birth: was.birth, writer: was.writer, loadedAt: was.loadedAt, thread: was.thread };
}

/**
 * The pane's binding ends (its read found its conversation otherwise, or the pane went away), and so does any binding a
 * display read in flight would make: the end is counted only where there is either, so a read that finds its conversation
 * otherwise, as most do, counts nothing.
 */
export function endDisplayBinding(paneId: string): void { if (bindings.has(paneId) || (reading.get(paneId) ?? 0) > 0) end(paneId); }

/** display reads in flight, by pane: endDisplayBinding ends what they would bind */
const reading = new Map<string, number>();

/**
 * A display read begins: the order it begins at (`since`), `stands()` whether nothing changed in the pane since, and
 * `done` once it ended, however.
 */
export function beginDisplayRead(paneId: string): { since: number; stands: () => boolean; shownStill: (shown: { thread: string; at: number }) => boolean; done: () => void } {
  reading.set(paneId, (reading.get(paneId) ?? 0) + 1);
  let open = true;
  const since = order;
  return {
    since,
    stands: () => standsSince(paneId, since),
    shownStill: (shown) => shownStill(paneId, shown.thread, shown.at) && notEndedSince(paneId, since),
    done: () => {
      if (!open) return;
      open = false;
      const left = (reading.get(paneId) ?? 1) - 1;
      if (left > 0) reading.set(paneId, left); else reading.delete(paneId);
    },
  };
}

/**
 * A page read through the binding stood: its rollout's size and last bytes as now are what the next read is held to, so
 * a file cut back to what it was before is told. The status line's sighting (`seenAt`) does not move: only the status
 * line itself moves that. A size never goes back (a read that ended later than a newer one, with an older size, changes
 * nothing), nor is anything recorded across an end.
 */
export function noteKeptRead(paneId: string, thread: string, since: number): void {
  const was = bindings.get(paneId);
  if (was === undefined || was.thread !== thread || !standsSince(paneId, since)) return;
  const file = (() => { try { return statSync(was.path); } catch { return null; } })();
  if (file === null || file.ino !== was.ino || file.birthtimeMs !== was.born || file.size <= was.size) return;
  const tail = tailPrint(was.path, file.size);
  if (tail === null || bindings.get(paneId) !== was || !standsSince(paneId, since) || file.size <= was.size) return;
  Object.assign(was, { size: file.size, tail });
}
