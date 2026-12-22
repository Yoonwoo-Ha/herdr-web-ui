/**
 * The tasks agents in this PC's panes hand to agents in other panes (packages/protocol/delegation.ts). The book owns
 * each task from its creation to its end: it pins the target conversation once, sends the task once through the
 * existing guarded Chat send (`send`, the task id as its command key), follows it by that send's task receipt
 * (task-receipts.ts, matched by the send's own receipt scope) and its target's own status, and ends it on its own deadline.
 * It knows panes by their terminals, which herdr keeps across moves: a loop and a key are a terminal's, never a pane
 * ID's. It refuses a loop, a reused key, a target that asks its person something, and a cancel that is not the
 * delegator's. A cancel never touches the target: a task not typed yet is stopped where it is, one already typed is
 * released. It restricts no other input to either pane. Kept in memory only. With no task it runs nothing: its one
 * timer exists only while a task does.
 */
import { isAgentAtRest, isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import {
  DELEGATION_ENDED, DELEGATION_KEY_KEEP_MS, DELEGATION_REFUSALS,
  type Delegation, type DelegationRefusal, type DelegationState, type DelegationsFrame,
} from "../../../packages/protocol/delegation.ts";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import type { TaskReceipt } from "../../../packages/protocol/session-turn.ts";

export class DelegationRefused extends Error {
  constructor(readonly code: DelegationRefusal, readonly status: number) { super(DELEGATION_REFUSALS[code]); }
}

/** The target as the host confirmed it when the task was made: the send holds to it. */
export interface DelegationPin {
  readonly binding: string;
  readonly terminal: string;
  readonly agent: string;
  /** the agent's process in front of the pane then, when the host saw one */
  readonly pid: number | null;
  /** when that process started, which tells it from a later one with its number. `null`: it cannot be looked at */
  readonly start: number | null;
}

/** How the send ended: typing started (`sent`), nothing was or will be typed (`refused`), or the PC cannot tell. */
export type SendResult = { readonly sent: true } | { readonly refused: { readonly code: string; readonly message: string } } | { readonly unknown: true };

/**
 * How a task's turn ended, as far as this PC saw it: `finished` (the turn is over), `lost` (it ran, and its end was not
 * seen), `undelivered` (nothing proved it running, so its delivery itself is not certain), or `gone` (its worker's process
 * ended in the open pane, and nobody took the conversation up there). The host's own reading: a Delegation does not carry it.
 */
export type DelegationEnding = "finished" | "lost" | "undelivered" | "gone";

export interface Sending {
  /** stop the send where it is: a write not yet made is never made (the send then ends refused) */
  abort(): void;
  readonly done: Promise<SendResult>;
  /** the scope of the send's own task receipts (task-receipts.ts): a receipt under any other is not this task's */
  readonly scope: string | undefined;
}

export interface DelegationPorts {
  /** the pane shows a card that waits for its person (an approval or a question) */
  waiting(paneId: string): boolean;
  /**
   * Sends `text` to `paneId` through the existing guarded Chat send, bound to `binding`, under `id` as its command key,
   * with the asker's own grant (`grant`, the route's): a device revoked meanwhile types nothing.
   */
  send(order: { readonly id: string; readonly paneId: string; readonly text: string; readonly binding: string; readonly grant: unknown }): Sending;
  publish(frame: DelegationsFrame): void;
  now(): number;
  newId(): string;
  /** Whether the very process `pin` names still runs. `undefined`: this PC cannot tell, which never ends a task. */
  running(pin: DelegationPin): boolean | undefined;
  /**
   * Who has the pinned terminal once that process ended: the same conversation in a new process (its pin), or nobody of
   * it (`null`). `undefined` proves neither: an agent there has not named its conversation yet, or the pane cannot be read.
   */
  successor(pin: DelegationPin): Promise<DelegationPin | null | undefined>;
  /** runs `run` at `at` (the host's clock); the returned function cancels it */
  schedule(at: number, run: () => void): () => void;
}

/** Who asked: the delegating pane and its terminal (stable across moves), and the asker's grant for the send. */
export interface DelegationSource {
  readonly pane: string;
  readonly terminal: string;
  readonly grant?: unknown;
}

interface Entry {
  delegation: Delegation;
  readonly hash: string;
  readonly slot: string;
  /** the delegating and the target terminal: what a loop is made of */
  readonly fromTerminal: string;
  readonly toTerminal: string;
  /** the scope of the send's own receipts */
  scope: string | undefined;
  /** the delegating pane closed while the send was on its way: a refusal now is that stop's */
  sourceGone?: boolean;
  /** the target's agent status as the roster read it at the start and its status changes told it since */
  status: string;
  /** the task's waiting flag as last told: a change is a change of the task */
  waiting: boolean;
  /** the send, while it is on its way */
  sending?: Sending | undefined;
  /** settles once the send ended and its result is in the record */
  readonly sent: Promise<void>;
  /** typed with no turn the agent names (Claude, Pi, Agy): the task follows the target's own status instead */
  untracked?: boolean;
  /** the target went from rest to work since the task was made: its turn may end before its delivery is confirmed */
  worked?: boolean;
  /** the target rests while work its turn started still runs: that turn goes on by itself */
  background?: boolean;
  /** the target as last confirmed: a worker its person started again in the same conversation is a new process */
  pin: DelegationPin;
  /** since when `pin`'s process is known to have ended */
  gone?: number | undefined;
  /** since when a new process has the conversation and has not worked in it: its rest is no turn's end */
  restarted?: number | undefined;
  /** when the worker's process is looked at next */
  lookAt?: number;
  /** a question to `successor` is on its way */
  asking?: boolean;
  /** how a task that is `done` or `unknown` ended */
  ending?: DelegationEnding;
  /** the cancel on its way: a second cancel answers what this one does */
  cancelling?: Promise<Delegation> | undefined;
}

/** A key, kept past its task's listing (DELEGATION_KEY_KEEP_MS): the same request is answered with that task. */
interface KeyRecord {
  readonly id: string;
  readonly hash: string;
  last?: Delegation;
}

const RECEIPT_STATE: Record<TaskReceipt["state"], DelegationState> = {
  sent: "sent", accepted: "accepted", started: "working",
  finished: "done", failed: "failed", cancelled: "cancelled", outcome_unknown: "unknown",
};

/** How long an ended task stays listed, and how many tasks the book holds at most. */
export const DELEGATION_KEEP_MS = 10 * 60_000;
export const DELEGATION_LIMIT = 64;
/** How long a task may stay without a change before the PC calls its end unknown: accepted and not run, or running. */
export const DELEGATION_IDLE_MS = 10 * 60_000;
export const DELEGATION_RUN_MS = 2 * 60 * 60_000;
/** How often the process of a worker that is not at work is looked at, and how long its person has to start it again. */
export const WORKER_LOOK_MS = 10_000;
export const WORKER_GONE_MS = 30_000;
/** Readers waiting for a change at once: one more is answered with what is there now. */
export const DELEGATION_WAITERS = 64;
/** Keys remembered at most; past it the oldest ended task's key goes first. */
export const DELEGATION_KEYS = 4096;
/** Requests making or replaying a task at once: one more is refused before the host reads any pane. */
export const DELEGATION_REQUESTS = 64;
const SUMMARY_CHARS = 80;

export class DelegationBook {
  private readonly entries = new Map<string, Entry>();
  private readonly keys = new Map<string, KeyRecord>();
  private readonly waits = new Set<() => void>();
  private requests = 0;
  private clock = 0;
  private timer: { at: number; cancel: () => void } | undefined;
  private pruning = false;

  constructor(private readonly ports: DelegationPorts) {}

  list(paneId?: string): Delegation[] {
    const all = [...this.entries.values()].map((entry) => this.shown(entry));
    return paneId === undefined ? all : all.filter(({ from, to }) => from === paneId || to === paneId);
  }

  get(id: string): Delegation | undefined {
    const entry = this.entries.get(id);
    return entry && this.shown(entry);
  }

  /** How a listed task that is `done` or `unknown` ended. */
  ending(id: string): DelegationEnding | undefined { return this.entries.get(id)?.ending; }

  /** Whether the pane asks its person something now: a task handed to it would be refused. */
  asks(paneId: string): boolean { return this.ports.waiting(paneId); }

  /** Whether any task is not over: none, and the routes and the hooks have nothing to look at. */
  open(): boolean {
    for (const { delegation } of this.entries.values()) if (!DELEGATION_ENDED.has(delegation.state)) return true;
    return false;
  }

  /**
   * Settles at the next change of any task, or when `signal` ends: a reader that waits asks no one in the meantime.
   * False when too many readers wait already: that one is answered at once.
   */
  changed(signal: AbortSignal): Promise<void> | false {
    if (this.waits.size >= DELEGATION_WAITERS) return false;
    return new Promise((resolve) => {
      const done = () => { this.waits.delete(done); signal.removeEventListener("abort", done); resolve(); };
      if (signal.aborted) return resolve();
      this.waits.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  /**
   * Admits one request that makes or replays a task, before it reads any pane: the returned function lets it go. Past
   * DELEGATION_REQUESTS at once, refused.
   */
  admit(): () => void {
    if (this.requests >= DELEGATION_REQUESTS) throw new DelegationRefused("limit", 429);
    this.requests++;
    let left = false;
    return () => { if (!left) { left = true; this.requests--; } };
  }

  /**
   * The task `source` made under `key`, when it made one: the same request answers it (and its send, never repeated),
   * another request under the key is refused. Asked before anything is pinned or sent.
   */
  replay(source: DelegationSource, key: string, request: unknown): { delegation: Delegation; sent: Promise<void>; replayed: true } | undefined {
    this.prune();
    const record = this.keys.get(slotOf(source, key));
    if (!record) return undefined;
    if (record.hash !== JSON.stringify(request)) throw new DelegationRefused("key_reused", 409);
    const entry = this.entries.get(record.id);
    if (entry) return { delegation: this.shown(entry), sent: entry.sent, replayed: true };
    return record.last ? { delegation: record.last, sent: Promise.resolve(), replayed: true } : undefined;
  }

  /**
   * Records a task `source` hands to the pinned target and sends it, once. `request` is what the caller asked, for its
   * key (replay). Refused, nothing is recorded and nothing is sent. A loop is told by the panes' terminals, which a move
   * keeps: a pane ID a move made new is the same pane here.
   */
  delegate(source: DelegationSource, to: string, message: string, key: string, request: unknown,
    roster: { from: string | null; to: string | null; status?: string; taskId?: string }, pin: DelegationPin): { delegation: Delegation; sent: Promise<void>; replayed: boolean } {
    const replayed = this.replay(source, key, request);
    if (replayed) return replayed;
    const from = source.pane;
    if (source.terminal === pin.terminal) throw new DelegationRefused("self", 409);
    if (this.leadsTo(pin.terminal, source.terminal)) throw new DelegationRefused("loop", 409);
    if (this.ports.waiting(to)) throw new DelegationRefused("waiting", 409);
    if (this.entries.size >= DELEGATION_LIMIT) throw new DelegationRefused("limit", 429);
    const now = this.tick();
    const delegation: Delegation = {
      id: this.ports.newId(), from, from_agent: roster.from, to, to_agent: roster.to,
      ...(roster.taskId && { task_id: roster.taskId }),
      summary: summaryOf(message), state: "sent", created_at: now, updated_at: now,
    };
    const sending = this.ports.send({ id: delegation.id, paneId: to, text: message, binding: pin.binding, grant: source.grant });
    let entry!: Entry;
    const sent = sending.done.then((result) => this.sendEnded(entry, result), () => this.sendEnded(entry, { unknown: true }));
    const slot = slotOf(source, key);
    const hash = JSON.stringify(request);
    entry = { delegation, hash, slot, fromTerminal: source.terminal, toTerminal: pin.terminal, scope: sending.scope, pin,
      status: roster.status ?? "unknown", waiting: false, sending, sent };
    this.entries.set(delegation.id, entry);
    this.keys.delete(slot);
    this.keys.set(slot, { id: delegation.id, hash });
    this.publish();
    return { delegation, sent, replayed: false };
  }

  private sendEnded(entry: Entry, result: SendResult): void {
    entry.sending = undefined;
    if (this.entries.get(entry.delegation.id) !== entry) return;
    const { state } = entry.delegation;
    if ("refused" in result) {
      // nothing was typed: a cancel's or a closed delegator's refusal is that stop's, any other the task's failure
      if ((entry.cancelling || entry.sourceGone) && (state === "sent" || state === "accepted" || state === "failed")) this.update(entry, { state: "cancelled" }, true);
      else if (state === "sent" || state === "accepted" || state === "failed") this.update(entry, { state: "failed", refused: { ...result.refused } }, true);
    } else if ("sent" in result) {
      // typing started: its receipt (task-receipts.ts) moved the task already, or will
      if (state === "sent") this.update(entry, { state: "accepted" });
    } else if (state === "sent" || state === "accepted") {
      // the PC cannot tell what was typed (a cancel between the paste and Enter may leave the text in the target's box)
      this.update(entry, { state: "unknown" });
    }
    // the task's own deadline starts now that no send holds it
    this.prune();
  }

  /** Whether terminal `from` is, directly or through other open tasks, working for terminal `to`: a task back would loop. */
  private leadsTo(to: string, from: string): boolean {
    const seen = new Set<string>();
    const workers = [from];
    while (workers.length > 0) {
      const terminal = workers.pop()!;
      if (seen.has(terminal)) continue;
      seen.add(terminal);
      for (const entry of this.entries.values()) {
        if (entry.toTerminal !== terminal || DELEGATION_ENDED.has(entry.delegation.state)) continue;
        if (entry.fromTerminal === to) return true;
        workers.push(entry.fromTerminal);
      }
    }
    return false;
  }

  /**
   * A send's receipt changed (TaskReceipts.watch), under `scope`. Only the book's own sends count: the task's command key
   * under its own send's scope, never another sender's receipt that reused the key.
   */
  receipt(receipt: TaskReceipt, scope: string | undefined): void {
    const own = this.entries.get(receipt.request_id);
    if (!own || own.scope === undefined || own.scope !== scope) return;
    // a refusal while the send is still on its way is decided by the send's own end, which knows whether it was a cancel's
    if (receipt.state === "failed" && own.sending) return;
    if (receipt.state === "outcome_unknown" && own.delegation.state !== "working" && own.delegation.turn_id === undefined && own.delegation.state !== "sent") {
      // typed with no turn named: the task stays open, following the target's status (observe), which may run it already
      own.untracked = true;
      if (isAgentBusy(own.status)) this.update(own, { state: "working" });
      // a short turn is over before its delivery is confirmed (Agy's waits for its ledger)
      else if (own.worked) {
        this.update(own, { state: "working" });
        this.rested(own);
      }
      return;
    }
    this.update(own, { state: RECEIPT_STATE[receipt.state], ...(receipt.turn_id === undefined ? {} : { turn_id: receipt.turn_id }) });
  }

  /**
   * What the host tells its pages (status.ts broadcastAll): a target's status moves its tasks and their waiting flag,
   * a pane herdr moved takes its tasks along, and a pane that ended ends the tasks it ran.
   */
  observe(message: ServerMessage): void {
    if (message.type === "pane-moved") {
      // the pane's new ID, as Chat shows it; its terminal, all the book knows it by, is the same: nothing else changes
      let moved = false;
      for (const entry of this.entries.values()) {
        const { from, to } = entry.delegation;
        if (from !== message.from && to !== message.from) continue;
        entry.delegation = { ...entry.delegation, ...(from === message.from ? { from: message.to } : {}), ...(to === message.from ? { to: message.to } : {}) };
        moved = true;
      }
      if (moved) this.publishOnly();
      return;
    }
    if (message.type === "pane-exited") return this.paneGone(message.pane_id);
    if (message.type !== "pane-status" || this.entries.size === 0) return;
    const status = message.agent_status;
    let looked = false;
    for (const entry of this.entries.values()) {
      const { delegation } = entry;
      if (delegation.to !== message.pane_id || DELEGATION_ENDED.has(delegation.state)) continue;
      if (isAgentBusy(status) && isAgentAtRest(entry.status)) entry.worked = true;
      entry.status = status;
      entry.background = message.background_wait === true;
      if (isAgentBusy(status)) entry.restarted = undefined;
      if (this.watched(entry)) { this.look(entry); looked = true; }
      if (entry.untracked && isAgentBusy(status) && delegation.state === "accepted") this.update(entry, { state: "working" });
      else if (this.rested(entry)) continue;
      else if (this.waitingNow(entry) !== entry.waiting) this.update(entry, {});
    }
    if (looked) this.prune();
  }

  /**
   * Whether the worker's process has to be looked at: its pane is not at work, so no turn on its screen explains the
   * wait. A send on its way has its own end first. A process already known to have ended is followed in any state.
   */
  private watched(entry: Entry): boolean {
    const { pid, start } = entry.pin;
    return !entry.sending && pid !== null && start !== null && (entry.gone !== undefined || !isAgentBusy(entry.status));
  }

  /**
   * Looks whether the worker still runs. Once its process ended, its person has WORKER_GONE_MS to start the agent again:
   * the same conversation in a new process takes the task over, and a task nobody took over ends there. While neither is
   * proven the task goes on, to its own deadline.
   */
  private look(entry: Entry): void {
    const now = this.ports.now();
    entry.lookAt = now + WORKER_LOOK_MS;
    if (entry.gone === undefined) {
      if (this.ports.running(entry.pin) !== false) return;
      entry.gone = now;
    }
    if (entry.asking) return;
    entry.asking = true;
    const { pin } = entry;
    void this.ports.successor(pin).catch(() => undefined).then((next) => {
      entry.asking = false;
      if (this.entries.get(entry.delegation.id) !== entry || DELEGATION_ENDED.has(entry.delegation.state) || entry.gone === undefined) return;
      if (next) {
        // the turn it was given ended with its process: from here the task follows what the conversation does next
        entry.pin = next;
        entry.gone = undefined;
        entry.untracked = true;
        entry.restarted = isAgentBusy(entry.status) ? undefined : this.ports.now();
        this.prune();
      } else if (next === null && this.ports.now() - entry.gone >= WORKER_GONE_MS) this.update(entry, { state: "unknown" }, false, "gone");
    });
  }

  /**
   * Ends a running task whose agent names no turn once its target rests. That turn is over, and nothing says how: it
   * stays `unknown`, `finished` only as its ending. A rest on the turn's own background work ends nothing, nor does that
   * of a worker whose process ended: Herdr 1 reads a killed Claude done before it reads its pane unknown.
   */
  private rested(entry: Entry): boolean {
    if (!entry.untracked || entry.background || entry.delegation.state !== "working" || !isAgentAtRest(entry.status)) return false;
    if (entry.gone !== undefined || entry.restarted !== undefined || this.ports.running(entry.pin) === false) return false;
    this.update(entry, { state: "unknown" }, false, "finished");
    return true;
  }

  /**
   * A pane closed or exited: the tasks it ran end there, and a send on its way stops. A delegator that left before its
   * task was typed takes it along: that send stops where it is (`cancelled`).
   */
  paneGone(paneId: string): void {
    for (const entry of this.entries.values()) {
      if (DELEGATION_ENDED.has(entry.delegation.state)) continue;
      if (entry.delegation.to === paneId) {
        entry.sending?.abort();
        this.update(entry, { state: "unknown" });
      } else if (entry.delegation.from === paneId && entry.sending) {
        entry.sourceGone = true;
        entry.sending.abort();
      }
    }
  }

  /** The runtime was replaced: no pane ID names what it named. Every task not over ends; its send stops where it is. */
  runtimeReplaced(): void {
    for (const entry of this.entries.values()) {
      if (DELEGATION_ENDED.has(entry.delegation.state)) continue;
      entry.sending?.abort();
      this.update(entry, { state: "unknown" });
    }
  }

  /**
   * Stops a task: by its delegator (`by`) or a person (`by` undefined). It never touches the target: a send still on
   * its way is stopped there (`cancelled`, nothing typed); a task typing started for is `released`: the delegator stops
   * waiting on it, and the target's person, or the target agent, ends that turn. One that ended is only marked taken
   * back when asked.
   */
  cancel(id: string, by: string | undefined, takeBack: boolean): Promise<Delegation> {
    const entry = this.entries.get(id);
    if (!entry) return Promise.reject(new DelegationRefused("not_found", 404));
    if (by !== undefined && by !== entry.delegation.from) return Promise.reject(new DelegationRefused("not_delegator", 403));
    const back = takeBack ? { taken_back: true as const } : {};
    const settle = (): Delegation => {
      if (!DELEGATION_ENDED.has(entry.delegation.state)) this.update(entry, { state: "released", ...back });
      else if (takeBack && !entry.delegation.taken_back) this.update(entry, back);
      return this.shown(entry);
    };
    if (entry.cancelling) return entry.cancelling.then(settle);
    if (!entry.sending) return Promise.resolve(settle());
    entry.sending.abort();
    entry.cancelling = entry.sent.then(settle).finally(() => { entry.cancelling = undefined; });
    return entry.cancelling;
  }

  private tick(): number {
    this.clock = Math.max(this.ports.now(), this.clock + 1);
    return this.clock;
  }

  /** `over`: the change may carry the end over a refusal its receipt told first (sendEnded) */
  private update(entry: Entry, change: Partial<Pick<Delegation, "state" | "turn_id" | "taken_back" | "refused">>, over = false, ending?: DelegationEnding): void {
    const ended = DELEGATION_ENDED.has(entry.delegation.state) && !(over && entry.delegation.state === "failed");
    // a task's end is told once: a later receipt of its send changes nothing, as a later report changes no receipt
    const { state, ...rest } = change;
    if (!ended && (state === "done" || state === "unknown")) {
      const ran = entry.delegation.state === "working" || entry.delegation.turn_id !== undefined || entry.worked;
      entry.ending = ending ?? (state === "done" ? "finished" : ran ? "lost" : "undelivered");
    }
    // later than every change before, of any task: a reader waiting past what it saw (`since`) never misses one
    entry.delegation = { ...entry.delegation, ...rest, ...(state !== undefined && !ended ? { state } : {}), updated_at: this.tick() };
    entry.waiting = this.waitingNow(entry);
    this.publish();
  }

  private waitingNow(entry: Entry): boolean {
    return !DELEGATION_ENDED.has(entry.delegation.state) && (entry.status === "blocked" || this.ports.waiting(entry.delegation.to));
  }

  private shown(entry: Entry): Delegation {
    return this.waitingNow(entry) ? { ...entry.delegation, waiting: true } : entry.delegation;
  }

  /** Ends the tasks past their deadline and drops the ended ones kept long enough; then waits for the next deadline only. */
  private prune(): void {
    if (this.pruning) return;
    this.pruning = true;
    try { this.pruneNow(); } finally { this.pruning = false; }
  }

  private pruneNow(): void {
    const now = this.ports.now();
    let next = Infinity;
    for (const [id, entry] of this.entries) {
      const { state, updated_at } = entry.delegation;
      if (DELEGATION_ENDED.has(state)) {
        if (updated_at + DELEGATION_KEEP_MS <= now) {
          this.entries.delete(id);
          // the key outlives the listing: the same request is still answered with this task
          const record = this.keys.get(entry.slot);
          if (record?.id === id) record.last = entry.delegation;
          this.publishOnly();
          continue;
        }
        next = Math.min(next, updated_at + DELEGATION_KEEP_MS);
        continue;
      }
      // the send has its own deadline (its port); a task left accepted, or running, past its own ends unknown
      if (entry.sending) continue;
      // a turn that ended with its process runs no more, unless a new one is at work: it waits as a task not begun does
      const cut = isAgentBusy(entry.status) ? undefined : entry.gone ?? entry.restarted;
      const deadline = cut !== undefined ? Math.max(updated_at, cut) + DELEGATION_IDLE_MS
        : updated_at + (state === "working" ? DELEGATION_RUN_MS : DELEGATION_IDLE_MS);
      if (deadline <= now) {
        this.update(entry, { state: "unknown" });
        next = Math.min(next, entry.delegation.updated_at + DELEGATION_KEEP_MS);
        continue;
      }
      next = Math.min(next, deadline);
      if (!this.watched(entry)) continue;
      if ((entry.lookAt ?? now) <= now) this.look(entry);
      next = Math.min(next, entry.lookAt!);
    }
    // a remembered key goes once its day is over, or when too many are kept (the oldest first); no timer waits for it
    for (const [slot, record] of this.keys) {
      if (this.keys.size <= DELEGATION_KEYS && (!record.last || record.last.updated_at + DELEGATION_KEY_KEEP_MS > now)) continue;
      if (!record.last && this.entries.has(record.id)) continue;
      this.keys.delete(slot);
    }
    this.arm(next);
  }

  private arm(at: number): void {
    if (this.timer?.at === at) return;
    this.timer?.cancel();
    this.timer = at === Infinity ? undefined : { at, cancel: this.ports.schedule(at, () => { this.timer = undefined; this.prune(); }) };
  }

  private publishOnly(): void {
    this.ports.publish({ type: "delegations", delegations: this.list() });
    for (const wake of [...this.waits]) wake();
  }

  private publish(): void {
    this.publishOnly();
    this.prune();
  }
}

function slotOf(source: DelegationSource, key: string): string {
  return JSON.stringify([source.terminal, key]);
}

function summaryOf(message: string): string {
  const line = message.trim().split("\n", 1)[0]!.trim();
  return line.length <= SUMMARY_CHARS ? line : `${line.slice(0, SUMMARY_CHARS - 1)}…`;
}
