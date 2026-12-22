/**
 * Formal TLA-ts model of `TaskReceipts` (`apps/host/core/task-receipts.ts`).
 *
 * Imports and drives the production `TaskReceipts` class directly. The queue around it follows `PendingInputs`
 * (`apps/host/panes/pending-input.ts`): a row is listed as it is added, claimed, held, left by its page and settled, and
 * named as it goes. A row is listed a moment before its submit is answered, so it may be on its way by then, or left
 * uncertain, but not sent. A page may also send its message again while the row is still listed (`PendingRequestBook`),
 * once the PC works on that send no more. `dispatchPending` (`apps/host/core/pending.ts`) gives the rest of the order: the agent may name its
 * turn while the try is under way, then the row is settled, then `settled` is told. The end of a turn comes whenever the
 * agent tells it, also after the key was used again.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged at every receipt told:
 *   - the states of a send only go forward, and it ends once;
 *   - it starts only as the turn the agent named for it, and ends as that turn did;
 *   - it is cancelled only when its row was discarded before it went, or its turn was;
 *   - it is unknown only when it went, or may have, with no turn named, and no try of it is still under way.
 * - `followsWhatStillRuns`: the PC works on a send for exactly as long as its row can go by itself or its turn runs, and
 *   on none it gave up to make room for another.
 *
 * Bounds: 1 key used for 2 sends, each typed at once or queued as 1 row, 2 tries, 1 page that leaves, room for 1 send.
 * Left out: the time a receipt is kept, and who may look one up.
 *
 * Traceability: `apps/host/core/task-receipts.ts`, `apps/host/core/pending-frames.ts`
 */
import { TaskReceipts } from "../apps/host/core/task-receipts.ts";
import type { HarnessTask } from "../apps/host/agents/common/command-driver.ts";
import type { PendingMessage, PendingRemoval } from "../packages/protocol/protocol.ts";
import type { TaskOutcome, TaskReceipt } from "../packages/protocol/session-turn.ts";

Date.now = () => 0;

const KEY = "k";
const ORDER = { sent: 0, accepted: 1, started: 2, finished: 3, failed: 3, cancelled: 3, outcome_unknown: 3 } as const;

let sends = 0;
/** the newest send: its last state told, and what became of it */
let told: TaskReceipt["state"] | "none" = "none";
let row: "none" | "queued" | "held" | "sending" | "uncertain" = "none";
/** a try is under way: the row is on its way to the agent */
let trying = false;
let tries = 0;
/** the send the row was made for: one asked again under the key keeps the row */
let rowOf = 0;
let left = false;
let went = false;
let discarded = false;
let turn: 0 | 1 | 2 = 0;
let turnEnd: TaskOutcome | null = null;
/** another send took its place: nothing is told of it any more */
let forgotten = false;
/** the turns that still run, by the send they are of */
const running: { readonly of: number; readonly end: (outcome: TaskOutcome) => void }[] = [];
let violation: string | null = null;

const receipts = new TaskReceipts(new Set(), () => undefined, () => 0, 1, 1, () => {}, () => {});
receipts.watch(({ state, turn_id }, key) => {
  if (key !== KEY) return;
  if (told !== "none" && ORDER[state] <= ORDER[told]) violation ??= `${state} told after ${told}`;
  told = state;
  if (state === "started" && turn_id !== `turn-${String(turn)}`) violation ??= "started as a turn the agent did not name for it";
  if (state === "finished" || (state === "failed" && went)) { if (turnEnd !== state) violation ??= `${state}, which its turn did not`; }
  if (state === "cancelled" && !discarded && turnEnd !== "cancelled") violation ??= "cancelled, though nobody discarded it";
  if (state === "outcome_unknown" && (turn !== 0 ? turnEnd !== "outcome_unknown" : trying || !went)) violation ??= "unknown, though the PC knows better";
});

const id = (): string => `row-${String(rowOf)}`;
const list = (removed: PendingRemoval["outcome"] | null = null): void => {
  const messages = row === "none" ? [] : [{ id: id(), state: row } as PendingMessage];
  receipts.queue(messages, removed === null ? undefined : [{ id: id(), outcome: removed } as PendingRemoval]);
};
const named = (): HarnessTask => {
  const { promise, resolve } = Promise.withResolvers<TaskOutcome>();
  turn = sends === 1 ? 1 : 2;
  running.push({ of: sends, end: resolve });
  return { id: `turn-${String(turn)}`, outcome: promise } as HarnessTask;
};

/** A submit is taken up. The key of an earlier send is used again only once the PC works on that one no more. */
export const submits = (): void => {
  if (sends >= 2 || receipts.active(KEY) || row !== "none" || trying) return;
  sends += 1;
  rowOf = sends; told = "none"; tries = 0; went = false; discarded = false; turn = 0; turnEnd = null; forgotten = false;
  receipts.begin(KEY, "p", "r");
  told = "sent";
};

/** The page sends the same message again though its row is still listed, and the PC works on it no more or knows it no more. */
export const submitsAgain = (): void => {
  if (sends >= 2 || receipts.active(KEY) || row === "none" || (trying && turn !== 0)) return;
  sends += 1;
  turn = 0; turnEnd = null; forgotten = false; told = "none";
  receipts.begin(KEY, "p", "r");
  told = "sent";
};

/** The queue keeps the message and lists it, a moment before the submit is answered. */
export const isQueued = (as: "queued" | "held"): void => {
  if (told !== "sent" || row !== "none") return;
  row = as;
  list();
};

/** Another send needs the room of this one, whatever became of it: the PC knows it no more, though its turn may run on. */
export const makesRoom = (): void => {
  if (sends !== 1 || forgotten || told === "sent") return;
  receipts.begin("other", "p", "other");
  forgotten = true;
};

/** The submit is answered: kept as a row, as that row is by now, refused, or typed at once, as a turn the agent names or not. */
export const answers = (how: "queued" | "refused" | "typed" | "turn"): void => {
  if (told !== "sent" || (how === "queued") !== (row !== "none")) return;
  if (row !== "none") { receipts.accepted(KEY, { id: id(), state: row }, trying); return; }
  if (how === "refused") { receipts.report(KEY, "failed"); return; }
  went = true;
  if (how === "turn") receipts.started(KEY, named());
  receipts.typed(KEY);
};

export const tryStarts = (): void => {
  if ((row !== "queued" && row !== "held") || trying || tries >= 2) return;
  tries += 1;
  trying = true;
  row = "sending";
  list();
};

/** The page leaves the pane: a row on its way is uncertain from here, and one that waits is held. */
export const pageLeaves = (): void => {
  if (left || (row !== "queued" && row !== "sending")) return;
  left = true;
  row = trying ? "uncertain" : "held";
  list();
};

export const agentNamesTurn = (): void => {
  if (!trying || turn !== 0 || told === "sent") return;
  went = true;
  receipts.dispatched(id(), named());
};

/** The try is over: the message went, may have, or was put off and waits again. */
export const trySettles = (how: "sent" | "uncertain" | "queued" | "held"): void => {
  if (!trying || (how === "sent" ? told === "sent" : turn !== 0)) return;
  trying = false;
  if (how === "sent" || how === "uncertain") went = true;
  row = how === "sent" ? "none" : how;
  list(how === "sent" ? "sent" : null);
  receipts.settled(id());
};

export const rowDiscarded = (): void => {
  if (trying || row === "none" || row === "sending" || told === "sent") return;
  if (row !== "uncertain") discarded = true;
  const outcome = row === "uncertain" ? "dismissed" : "discarded";
  row = "none";
  list(outcome);
};

export const turnEnds = (outcome: TaskOutcome): void => {
  const first = running.shift();
  if (first === undefined) return;
  if (first.of === sends) turnEnd = outcome;
  first.end(outcome);
};

export const nothingWrongWasSeen = (): boolean => violation === null;
export const followsWhatStillRuns = (): boolean =>
  sends === 0 || forgotten ? !receipts.active(KEY) : receipts.active(KEY) === (told === "sent" || row === "queued" || (trying && turn === 0) || (turn !== 0 && turnEnd === null));
