/**
 * Formal TLA-ts model of `DelegationBook` (`apps/host/core/delegations.ts`).
 *
 * Imports and exhaustively exercises the production `DelegationBook` class directly across
 * task delegation (including self-delegation, 2-cycle, and 3-cycle refusal), idempotent key
 * replay & key-reuse rejection, pane moves (terminal identity preservation), asynchronous send
 * settlement (sent/refused/unknown), task receipts, cancel (pre-typed abort & post-typed release),
 * and `paneGone` cleanup.
 *
 * Bounds (bounded for finite-state exploration in tla@0.0.22):
 * - 3 terminals (`"t1" | "t2" | "t3"`) with canonical chain order (`t1 -> t2`, `t2 -> t3`) plus
 *   stateless self/2-cycle/3-cycle refusal probes tested across every reachable state (including
 *   after `pane-moved`!), up to 2 lifecycle ops (`finishSend`, `cancelTask`, `deliverReceipt`, `paneGone`).
 *
 * Traceability: `apps/host/core/delegations.ts`, `packages/protocol/delegation.ts`
 */
import {
  DelegationBook,
  DelegationRefused,
  type DelegationPorts,
  type Sending,
  type SendResult,
} from "../apps/host/core/delegations.ts";
import { DELEGATION_ENDED } from "../packages/protocol/delegation.ts";

type TermId = "t1" | "t2" | "t3";
type TaskId = "d1" | "d2";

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
  publish: () => {},
  now: () => 1_000,
  newId: () => `d${String(idSeq++)}`,
  schedule: () => () => {},
};

const book = new DelegationBook(ports);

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
      { binding: to, terminal: to, agent: "claude", pid: 1 },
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
        { binding: to, terminal: to, agent: "claude", pid: 1 },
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

export const delegateNext = (edge: "self" | "t1-t2" | "t2-t1" | "t2-t3" | "t3-t1"): void => {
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
  if (movedTerm !== null || created === 0) return;
  movedTerm = term;
  book.observe({ type: "pane-moved", from: term, to: `${term}-moved` });
  recordTerminalStates();
};

export const finishSend = (outcome: "sent" | "refused" | "unknown"): void => {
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
  if (lifecycleOps >= 2) return;
  const existing = book.get("d1") ?? book.get("d2");
  if (!existing || DELEGATION_ENDED.has(existing.state)) return;
  lifecycleOps += 1;
  void book.cancel(existing.id, existing.from, false);
  recordTerminalStates();
};

export const deliverReceipt = (state: "started" | "finished"): void => {
  if (lifecycleOps >= 2) return;
  const existing = book.get("d1") ?? book.get("d2");
  if (!existing || DELEGATION_ENDED.has(existing.state)) return;
  lifecycleOps += 1;
  book.receipt({ type: "task-receipt", pane_id: existing.to, request_id: existing.id, state, turn_id: "turn1" }, "s1");
  recordTerminalStates();
};

export const paneGone = (term: "t1" | "t2"): void => {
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
