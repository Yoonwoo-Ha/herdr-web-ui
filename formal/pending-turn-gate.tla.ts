/**
 * Formal TLA-ts model of `PendingInputs` turn gate & queue ordering (`apps/host/panes/pending-input.ts`).
 *
 * Imports and drives the production `PendingInputs` class directly as a fast CI safety gate
 * complementing the multi-million-state `verify-turn-gate` explorer. Verifies:
 * - `queueWaitsForTurnEvidence`: after `committing()`, `next()` offers nothing until either
 *   readings made after the commit show `working -> idle` (or `idle -> working -> idle` for
 *   Codex Send-now Escape restart), `turnOver(wait, true)` fires, or `expire()` holds queued rows.
 *   While `awaitTurn()` is held, `next()` offers nothing regardless of status, and if `turnOver(_, false)`
 *   falls back, it honors status evidence observed since the commit.
 * - `nativeQueuePreservesOrder`: `waiting(pane, "native")` returns `true` whenever an unsent,
 *   in-flight, blocking uncertain row, or awaited server turn exists.
 * - `noUncertainBypass`: while a blocking uncertain row exists, `next()` returns `null`.
 * - `replacedClearsAll`: after `replaced()`, no row remains listed or offerable.
 * - `neverLostNorSentTwice`: a message is listed until it was sent, and offered no more once it was. One refused because
 *   the pane shows another conversation (Claude moved its own to a background job, #6943) is held, and goes by a Send alone.
 *
 * Bounds (bounded for finite-state exploration):
 * - 1 pane (`"p1"`, optionally moved once to `"p2"`), up to 2 enqueued messages, up to 3 post-commit
 *   status events, 1 stale pre-commit baseline check, 1 `awaitTurn`/`turnOver` cycle, 1 `expire`.
 *
 * Traceability: `apps/host/panes/pending-input.ts`
 */
import { PendingInputs, PENDING_START_TIMEOUT_MS, type PendingIdentity } from "../apps/host/panes/pending-input.ts";

let pane: "p1" | "p2" = "p1";
let clockMs = 1_000;
let nextId = 1;
let enqueued = 0;
let commits = 0;
let statusOps = 0;
let checkedStale = false;
let toldOps = 0;
let expiredOnce = false;
let replaced = false;
let toldWait: object | null = null;

// Independent oracle state: status-based turn gate runs orthogonally to server-told `toldWait`
let statusPhase: "open" | "need-work" | "need-ready" | "restart-ready" | "restart-work" = "open";
let commitTime = 0;
let hasBlockingUncertain = false;
let refusedOnce = false;
/** the messages that reached the terminal, by the rows that left the list for it */
const sent: string[] = [];
let violationMsg: string | null = null;

const pending = new PendingInputs<string, string>(
  () => {},
  () => clockMs,
  PENDING_START_TIMEOUT_MS,
  () => `m${String(nextId++)}`,
);

const baseIdentity: PendingIdentity = { agent: "codex", terminalId: "t1", session: null };

export const enqueue = (held: boolean): void => {
  // what follows a refused message follows any held one
  if (replaced || enqueued >= 2 || hasBlockingUncertain || refusedOnce) return;
  // Second message is always queued so a live follower exercises turn-gate blocking behind the first
  if (enqueued === 1 && held) return;
  enqueued += 1;
  pending.enqueue("a", pane, enqueued, `msg-${String(enqueued)}`, "lease-a", baseIdentity, held);
};

export const drainAndCommit = (uncertainOutcome: boolean): void => {
  if (replaced || commits >= 1) return;
  const next = pending.next(pane);
  if (next === null) return;
  if (statusPhase !== "open" || toldWait !== null) {
    violationMsg = `next() offered ${next.message.id} while statusPhase=${statusPhase}, toldWait=${String(toldWait !== null)}`;
    return;
  }
  if (hasBlockingUncertain) {
    violationMsg = `next() offered ${next.message.id} while blocking uncertain row exists`;
    return;
  }
  if (!pending.claim(next, true)) return;
  commits += 1;
  commitTime = clockMs;
  pending.committing(next);
  if (uncertainOutcome) {
    pending.settle(next, { code: "uncertain_send", message: "uncertain" }, true);
    hasBlockingUncertain = true;
  } else {
    pending.settle(next);
    sent.push(next.message.id);
  }
  statusPhase = "need-work";
};

/** The pane's conversation is not the one the message was written for: nothing was typed. */
export const refuseBeforePaste = (): void => {
  if (replaced || refusedOnce || commits >= 1 || enqueued > 1) return;
  const next = pending.next(pane);
  if (next === null || !pending.claim(next, true)) return;
  refusedOnce = true;
  pending.settle(next, { code: "pending_target_changed", message: "changed" }, false);
  if (pending.next(pane) !== null) violationMsg = "a refused message was offered again by itself";
};

export const sendNowRestart = (): void => {
  if (replaced || commits >= 1 || hasBlockingUncertain || statusPhase !== "open") return;
  const list = pending.list("a", pane);
  const target = list.find((m) => m.state === "queued" || m.state === "held");
  if (!target) return;
  const rec = pending.get("a", pane, target.id);
  if (!rec || !pending.claim(rec, false)) return;
  commits += 1;
  commitTime = clockMs;
  // Codex Send now Escape restart: must see ready -> working -> ready before next queued turn
  pending.committing(rec, false, true);
  pending.settle(rec);
  sent.push(rec.message.id);
  statusPhase = "restart-ready";
};

export const statusEvent = (status: "working" | "idle"): void => {
  if (replaced) return;
  if (statusPhase === "open") {
    // Only seed initial readiness when pane status is unset (avoids idle/working churn before commits)
    if (pending.current(pane) !== undefined || status !== "idle") return;
    pending.status(pane, "idle");
    return;
  }
  if (statusOps >= 3) return;
  statusOps += 1;
  pending.status(pane, status);
  if (statusPhase === "restart-ready") {
    if (status === "idle") statusPhase = "restart-work";
  } else if (statusPhase === "restart-work") {
    if (status === "working") statusPhase = "need-ready";
  } else if (statusPhase === "need-work") {
    if (status === "working") statusPhase = "need-ready";
  } else if (statusPhase === "need-ready") {
    if (status === "idle") statusPhase = "open";
  }
};

export const staleBaseline = (): void => {
  if (replaced || checkedStale || commitTime === 0 || statusPhase === "open") return;
  checkedStale = true;
  // Snapshot asked BEFORE commitTime must never satisfy the turn gate!
  pending.baseline(pane, "idle", commitTime - 50);
};

export const awaitToldTurn = (): void => {
  if (replaced || toldWait !== null || toldOps >= 1) return;
  if (statusPhase !== "need-work" && statusPhase !== "need-ready") return;
  toldOps += 1;
  toldWait = pending.awaitTurn(pane);
};

export const toldTurnOver = (told: boolean): void => {
  if (replaced || toldWait === null) return;
  const wait = toldWait;
  toldWait = null;
  pending.turnOver(pane, wait, told);
  if (told) statusPhase = "open";
};

export const expireStartTimeout = (): void => {
  if (replaced || expiredOnce || toldWait !== null) return;
  if (statusPhase !== "need-work" && statusPhase !== "restart-ready" && statusPhase !== "restart-work") return;
  expiredOnce = true;
  clockMs += PENDING_START_TIMEOUT_MS + 1;
  pending.expire();
  const anyQueued = pending.list("a", pane).some((m) => m.state === "queued");
  if (!anyQueued) statusPhase = "open";
};

export const movePane = (): void => {
  if (replaced || pane === "p2" || enqueued === 0) return;
  pending.move("p1", "p2", { code: "pane_moved", message: "pane moved" });
  pane = "p2";
  toldWait = null;
  const anyQueued = pending.list("a", pane).some((m) => m.state === "queued");
  if (!anyQueued) statusPhase = "open";
};

export const replaceHerdr = (): void => {
  if (replaced || enqueued === 0) return;
  replaced = true;
  toldWait = null;
  hasBlockingUncertain = false;
  statusPhase = "open";
  pending.replaced(() => {});
};

export const queueWaitsForTurnEvidence = (): boolean => {
  if (violationMsg !== null) return false;
  if ((statusPhase !== "open" || toldWait !== null) && pending.next(pane) !== null) return false;
  return true;
};

export const nativeQueuePreservesOrder = (): boolean => {
  if (replaced) return true;
  const rows = pending.list("a", pane);
  const hasBlocking = rows.some((m) => m.state === "queued" || m.state === "sending" || m.state === "uncertain");
  if ((hasBlocking || toldWait !== null) && !pending.waiting(pane, "native")) return false;
  return true;
};

export const noUncertainBypass = (): boolean => !hasBlockingUncertain || pending.next(pane) === null;

export const replacedClearsAll = (): boolean =>
  !replaced || (pending.list("a", "p1").length === 0 && pending.list("a", "p2").length === 0 && pending.next(pane) === null);

export const neverLostNorSentTwice = (): boolean => {
  if (replaced) return true;
  const listed = pending.list("a", pane).map((m) => m.id);
  return sent.length + listed.length === enqueued && new Set([...sent, ...listed]).size === enqueued;
};
