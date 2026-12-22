/**
 * Formal TLA-ts model of `DelegationBook` (`apps/host/core/delegations.ts`).
 *
 * Imports and exhaustively exercises the production `DelegationBook` class directly across
 * task delegation (including self-delegation, 2-cycle, and 3-cycle refusal), idempotent key
 * replay & key-reuse rejection, pane moves (terminal identity preservation), asynchronous send
 * settlement (sent/refused/unknown), task receipts, cancel (pre-typed abort & post-typed release),
 * and `paneGone` cleanup.
 *
 * A second set of runs follows one task at work whose worker's process may end in its open pane. The kill, its person
 * starting the agent there again, what the runtime tells of the pane, a move of it, the book's own timer and the answer
 * to what it asked fall in any order. Verifies, judged as the task ends:
 * - `endsForWhatHappened`: it ends for a worker that is gone only once that process is known to have ended, nobody has its
 *   conversation in that terminal, no agent there has still to name its own, and its person had their time; never for a
 *   worker this PC cannot look at. A finished turn is claimed only of a process that still runs, and that worked.
 * - `aGoneWorkerIsHeardOf`: while the pane is not told to be at work the next look is ahead, and a worker that stays gone
 *   ends its task within the time its person has and one look.
 *
 * Bounds (bounded for finite-state exploration):
 * - each run is one of `RUNS`; the first, `book`, is all of the next line, and the others share none of it
 * - 3 terminals (`"t1" | "t2" | "t3"`) with canonical chain order (`t1 -> t2`, `t2 -> t3`) plus
 *   stateless self/2-cycle/3-cycle refusal probes tested across every reachable state (including
 *   after `pane-moved`!), up to 2 lifecycle ops (`finishSend`, `cancelTask`, `deliverReceipt`, `paneGone`).
 *
 * Its person's time counts from the end of the process the task follows: one started again that ended before the book
 * heard of it gives no new time.
 * Left out: an answer that was true as it was read and is not as it arrives, the status that differs per agent (any may be
 * told of a dead worker's pane), a worker a turn is named for, and how a process and a conversation are read
 * (delegation-target.ts; its tests have these).
 *
 * Traceability: `apps/host/core/delegations.ts`, `packages/protocol/delegation.ts`
 */
import {
  DelegationBook,
  DelegationRefused,
  WORKER_GONE_MS,
  WORKER_LOOK_MS,
  type DelegationPin,
  type DelegationPorts,
  type Sending,
  type SendResult,
} from "../apps/host/core/delegations.ts";
import { DELEGATION_ENDED } from "../packages/protocol/delegation.ts";
import { FULL } from "./bounds.ts";

type TermId = "t1" | "t2" | "t3";
type TaskId = "d1" | "d2";
type Run = "book" | "killed" | "again" | "moved" | "hidden";
/** How often each thing may happen in a run that follows a worker. */
const RUNS: Record<Exclude<Run, "book">, { readonly deaths: number; readonly returns: number; readonly frames: number; readonly looks: number; readonly moves: number }> = {
  // its person starts it again, or something else, or leaves it
  killed: { deaths: 1, returns: 1, frames: FULL ? 3 : 2, looks: FULL ? 5 : 4, moves: 0 },
  // the worker started again ends too, and the agent that was starting never names its conversation
  again: { deaths: 2, returns: FULL ? 2 : 1, frames: 2, looks: FULL ? 5 : 3, moves: 0 },
  moved: { deaths: 1, returns: 0, frames: 2, looks: 3, moves: 1 },
  // the PC cannot tell whether the process runs
  hidden: { deaths: 1, returns: 0, frames: 2, looks: 3, moves: 0 },
};

let run: Run | null = null;
const spent = { deaths: 0, returns: 0, frames: 0, looks: 0, moves: 0 };
/** the process that has the conversation, whether it runs, and who the worker's terminal shows */
let process = 1;
let alive = true;
let front: "worker" | "shell" | "starting" | "other" = "worker";
/** whether a turn was told of this process */
let worked = true;
let clock = 1_000;
let timer: { readonly at: number; readonly run: () => void } | null = null;
let asked: ((pin: DelegationPin | null | undefined) => void) | null = null;
/** the process the task follows: the one it was sent to, then each the book was told of */
let followed = 1;
/** since when that process has ended, since when nobody is there, and since when the pane is told not to be at work */
let endedAt = 0;
let leftAt = 0;
let restingAt: number | null = null;
let wrongEnd: string | null = null;

let idSeq = 1;
const pendingSends: { id: string; resolve: (r: SendResult) => void; settled: boolean }[] = [];
let created = 0;
let lifecycleOps = 0;
let sendCalls = 0;
let movedTerm: TermId | null = null;
let violated: string | null = null;

const seenTerminal = new Map<string, string>();
const taskTerms = new Map<string, { from: TermId; to: TermId }>();

const ports: DelegationPorts = {
  waiting: () => false,
  send: (order): Sending => {
    sendCalls += 1;
    let resolveFn!: (r: SendResult) => void;
    const done = new Promise<SendResult>((r) => { resolveFn = r; });
    const rec = { id: order.id, resolve: resolveFn, settled: false };
    pendingSends.push(rec);
    return {
      scope: "s1",
      done,
      abort: () => {
        if (!rec.settled) {
          rec.settled = true;
          rec.resolve({ refused: { code: "cancelled", message: "aborted" } });
        }
      },
    };
  },
  publish: () => { judgeEnd(); },
  now: () => clock,
  newId: () => `d${String(idSeq++)}`,
  running: (pin) => run === "hidden" ? undefined : alive && pin.pid === process,
  successor: () => new Promise((resolve) => { asked = resolve; }),
  schedule: (at, due) => {
    if (run === "book") return () => {};
    const mine = { at, run: due };
    timer = mine;
    return () => { if (timer === mine) timer = null; };
  },
};

const book = new DelegationBook(ports);
const pinOf = (terminal: TermId, pid = 1): DelegationPin => ({ binding: terminal, terminal, agent: "claude", pid, start: 1 });

function paneName(term: TermId): string {
  return term === movedTerm ? `${term}-moved` : term;
}

function isOpen(id: TaskId): boolean {
  const cur = book.get(id);
  return cur !== undefined && !DELEGATION_ENDED.has(cur.state);
}

function recordTerminalStates(): void {
  for (const d of book.list()) {
    const prev = seenTerminal.get(d.id);
    if (prev !== undefined && !DELEGATION_ENDED.has(d.state)) {
      violated = `Task ${d.id} reopened from ${prev} to ${d.state}`;
    }
    if (DELEGATION_ENDED.has(d.state) && prev === undefined) {
      seenTerminal.set(d.id, d.state);
    }
  }
}

function attemptDelegate(from: TermId, to: TermId, key: string, checkReplay: boolean): boolean {
  const req = { from, to, key };
  const beforeSends = sendCalls;
  try {
    const res = book.delegate(
      { pane: paneName(from), terminal: from },
      paneName(to),
      "work",
      key,
      req,
      { from: "codex", to: "claude", status: "idle" },
      pinOf(to),
    );
    taskTerms.set(res.delegation.id, { from, to });
    if (from === to) violated = "Self-delegation accepted";
    if (checkReplay) {
      const replayRes = book.delegate(
        { pane: paneName(from), terminal: from },
        paneName(to),
        "work",
        key,
        req,
        { from: "codex", to: "claude", status: "idle" },
        pinOf(to),
      );
      if (!replayRes.replayed || sendCalls !== beforeSends + 1) {
        violated = "Idempotent replay triggered a duplicate send";
      }
      let reusedRejected = false;
      try {
        book.replay({ pane: paneName(from), terminal: from }, key, { from, to, key, diff: true });
      } catch (err) {
        if (err instanceof DelegationRefused && err.code === "key_reused") reusedRejected = true;
      }
      if (!reusedRejected) violated = "Key reuse with different request was not refused";
    }
    return true;
  } catch (err) {
    if (!(err instanceof DelegationRefused)) violated = `Unexpected error: ${String(err)}`;
    return false;
  }
}

/** What the task ended for, against what is so as it ends. */
function judgeEnd(): void {
  if (run === null || run === "book" || seenTerminal.has("d1")) return;
  const state = book.get("d1")?.state;
  if (state === undefined || !DELEGATION_ENDED.has(state)) return;
  seenTerminal.set("d1", state);
  const ending = book.ending("d1");
  if (ending === "gone") {
    if (run === "hidden") wrongEnd = "a worker nobody can look at called gone";
    else if (front === "worker") wrongEnd = "a worker called gone that runs";
    else if (front === "starting") wrongEnd = "a worker called gone while an agent there may be it";
    else if (clock - endedAt < WORKER_GONE_MS) wrongEnd = "a worker called gone before its person had their time";
  } else if (ending === "finished" && run !== "hidden") {
    if (front !== "worker") wrongEnd = "a finished turn claimed of a process that ended";
    else if (!worked) wrongEnd = "a finished turn claimed of a worker that only started";
  }
}

const follows = (): boolean => run !== null && run !== "book" && isOpen("d1");
const spend = (what: keyof typeof spent): boolean => {
  if (run === null || run === "book" || !follows() || spent[what] >= RUNS[run][what]) return false;
  spent[what] += 1;
  return true;
};

/** Which run this is. One that follows a worker begins with its task at work. */
export const explore = (which: Run): void => {
  if (run !== null) return;
  run = which;
  if (which === "book") return;
  book.delegate({ pane: "t1", terminal: "t1" }, "t2", "work", "k1", null, { from: "codex", to: "claude", status: "idle" }, pinOf("t2"));
  for (const state of ["accepted", "outcome_unknown"] as const) book.receipt({ type: "task-receipt", pane_id: "t2", request_id: "d1", state }, "s1");
  book.observe({ type: "pane-status", pane_id: "t2", agent_status: "working" });
  pendingSends[0]!.settled = true;
  pendingSends[0]!.resolve({ sent: true });
};

/** The process in the worker's terminal ends. Nothing tells of it yet. */
export const dies = (): void => {
  if ((front !== "worker" && front !== "starting") || !spend("deaths")) return;
  if (front === "worker" && process === followed) endedAt = clock;
  front = "shell";
  alive = false;
  leftAt = clock;
};

/** Its person starts the agent again: in the same conversation, not named yet, or another one. */
export const startsAgain = (as: "worker" | "starting" | "other"): void => {
  if (front === "worker" || front === "other" || (front === "starting" && as === "starting") || !spend("returns")) return;
  front = as;
  if (as !== "worker") return;
  process += 1;
  alive = true;
  worked = false;
};

/** The runtime tells the pane's status. Herdr 1 reads a killed worker done before it reads its pane unknown. */
export const tells = (status: "working" | "background" | "done" | "unknown"): void => {
  if ((status === "working" && front === "shell") || (status === "background" && front !== "worker") || !spend("frames")) return;
  if (status === "working") { worked ||= front === "worker"; restingAt = null; } else restingAt ??= clock;
  book.observe({ type: "pane-status", pane_id: paneName("t2"), agent_status: status === "background" ? "idle" : status,
    ...(status === "background" && { background_wait: true as const }) });
};

export const moves = (): void => {
  if (movedTerm !== null || !spend("moves")) return;
  movedTerm = "t2";
  book.observe({ type: "pane-moved", from: "t2", to: "t2-moved" });
};

/** Time passes until the book's timer is due. */
export const timePasses = (): void => {
  if (timer === null || !spend("looks")) return;
  const due = timer;
  timer = null;
  clock = Math.max(clock, due.at);
  due.run();
};

/** What the book asked is answered, with what is so now. */
export const answers = (): void => {
  if (asked === null) return;
  const answer = asked;
  asked = null;
  if (front === "worker") followed = process;
  answer(front === "worker" ? pinOf("t2", process) : front === "starting" ? undefined : null);
};

export const endsForWhatHappened = (): boolean => wrongEnd === null;

export const aGoneWorkerIsHeardOf = (): boolean => {
  if (!follows() || run === "hidden" || restingAt === null) return true;
  if (asked === null && (timer === null || timer.at > clock + WORKER_LOOK_MS)) return false;
  return alive || front !== "shell" || asked !== null || clock - Math.max(leftAt, restingAt) <= WORKER_GONE_MS + WORKER_LOOK_MS;
};

export const delegateNext = (edge: "self" | "t1-t2" | "t2-t1" | "t2-t3" | "t3-t1"): void => {
  if (run !== "book") return;
  if (edge === "self") {
    // Stateless refusal check: DelegationBook throws BEFORE mutating clock/keys/entries
    if (attemptDelegate("t1", "t1", "k-self", false)) violated = "Self-delegation succeeded";
    return;
  }
  if (edge === "t1-t2") {
    if (created !== 0) return;
    if (attemptDelegate("t1", "t2", "k1", true)) created = 1;
    recordTerminalStates();
    return;
  }
  if (edge === "t2-t1") {
    if (!isOpen("d1")) return;
    if (attemptDelegate("t2", "t1", "k-c2", false)) violated = "2-cycle (t2->t1 while t1->t2 open) succeeded";
    return;
  }
  if (edge === "t2-t3") {
    if (created !== 1 || !isOpen("d1")) return;
    if (attemptDelegate("t2", "t3", "k2", false)) created = 2;
    recordTerminalStates();
    return;
  }
  if (!isOpen("d1") || !isOpen("d2")) return;
  if (attemptDelegate("t3", "t1", "k-c3", false)) violated = "3-cycle (t3->t1 while t1->t2->t3 open) succeeded";
};

export const movePane = (term: "t1" | "t2"): void => {
  if (run !== "book") return;
  if (movedTerm !== null || created === 0) return;
  movedTerm = term;
  book.observe({ type: "pane-moved", from: term, to: `${term}-moved` });
  recordTerminalStates();
};

export const finishSend = (outcome: "sent" | "refused" | "unknown"): void => {
  if (run !== "book") return;
  if (lifecycleOps >= 2) return;
  const next = pendingSends.find((s) => !s.settled);
  if (!next) return;
  lifecycleOps += 1;
  next.settled = true;
  if (outcome === "sent") next.resolve({ sent: true });
  else if (outcome === "unknown") next.resolve({ unknown: true });
  else next.resolve({ refused: { code: "failed", message: "refused" } });
  recordTerminalStates();
};

export const cancelTask = (): void => {
  if (run !== "book") return;
  if (lifecycleOps >= 2) return;
  const existing = book.get("d1") ?? book.get("d2");
  if (!existing || DELEGATION_ENDED.has(existing.state)) return;
  lifecycleOps += 1;
  void book.cancel(existing.id, existing.from, false);
  recordTerminalStates();
};

export const deliverReceipt = (state: "started" | "finished"): void => {
  if (run !== "book") return;
  if (lifecycleOps >= 2) return;
  const existing = book.get("d1") ?? book.get("d2");
  if (!existing || DELEGATION_ENDED.has(existing.state)) return;
  lifecycleOps += 1;
  book.receipt({ type: "task-receipt", pane_id: existing.to, request_id: existing.id, state, turn_id: "turn1" }, "s1");
  recordTerminalStates();
};

export const paneGone = (term: "t1" | "t2"): void => {
  if (run !== "book") return;
  if (lifecycleOps >= 2 || created === 0) return;
  const target = paneName(term);
  const open = book.list().some((d) => !DELEGATION_ENDED.has(d.state) && (d.from === target || d.to === target));
  if (!open) return;
  lifecycleOps += 1;
  book.paneGone(target);
  recordTerminalStates();
};

export const noCycleAndConsistent = (): boolean => {
  if (violated !== null) return false;
  const openEdges: { from: TermId; to: TermId }[] = [];
  for (const d of book.list()) {
    if (DELEGATION_ENDED.has(d.state)) continue;
    const pair = taskTerms.get(d.id);
    if (pair) openEdges.push(pair);
  }
  for (const a of openEdges) {
    if (a.from === a.to) return false;
    for (const b of openEdges) {
      if (a.to === b.from && b.to === a.from) return false;
      for (const c of openEdges) {
        if (a.to === b.from && b.to === c.from && c.to === a.from) return false;
      }
    }
  }
  return true;
};

export const terminalStatesSticky = (): boolean => {
  for (const [id] of seenTerminal) {
    const cur = book.get(id);
    if (cur && !DELEGATION_ENDED.has(cur.state)) return false;
  }
  return true;
};
