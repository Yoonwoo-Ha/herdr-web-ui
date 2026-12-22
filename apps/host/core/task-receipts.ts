import type { PendingMessage, PendingRemoval } from "../../../packages/protocol/protocol.ts";
import type { TaskOutcome, TaskReceipt } from "../../../packages/protocol/session-turn.ts";
import type { HarnessTask } from "../agents/common/command-driver.ts";
import type { Client } from "./connections.ts";

interface Entry {
  receipt: TaskReceipt;
  /** the queue row the send became, until that row went or the agent took it as a turn */
  row?: string;
  /** that row is held for its user's own Send now: the PC does nothing more with it by itself */
  parked: boolean;
  /** that row is on its way to the agent, which may yet name the turn it became (settled) */
  flying?: boolean;
  /** that row was listed uncertain while on its way: unknown, unless the agent names its turn before it settles */
  unsure?: boolean;
  /** when the receipt last changed, on `elapsed` */
  at: number;
  /** the connections that asked, each told what comes next: none for a send no page asked about (an older app's) */
  viewers?: WeakSet<Client>;
}

/** The key of a send's receipt, which its replay receipt has too: the sender's scope, the pane and the command key. */
export const taskKey = (scope: string, paneId: string, requestId: string): string => JSON.stringify([scope, paneId, requestId]);

/**
 * What became of each send that carried a command key (packages/protocol/session-turn.ts). It holds no text, socket,
 * lease or permission: answering from it never types. Kept in memory only, so a PC that restarted knows none of them.
 */
export class TaskReceipts {
  private readonly entries = new Map<string, Entry>();
  private readonly rows = new Map<string, string>();
  private readonly watchers = new Set<(receipt: TaskReceipt, key: string) => void>();

  constructor(
    private readonly clients: ReadonlySet<Client>,
    /** the scope of a connection's sends, as its submit has it: none for one that may not type */
    private readonly scope: (client: Client, paneId: string) => string | undefined,
    private readonly elapsed: () => number,
    private readonly keepMs: number,
    private readonly limit: number,
    /** a receipt changed: its send's replay window starts again */
    private readonly changed: (key: string) => void,
    private readonly tell: (client: Client, receipt: TaskReceipt) => void,
  ) {}

  /**
   * Tells `watcher` each later state of every send that has a receipt, with its key: the sender's scope, the pane and
   * the command key (delegations.ts follows its own sends by that key, never by the command key alone).
   */
  watch(watcher: (receipt: TaskReceipt, key: string) => void): () => void {
    this.watchers.add(watcher);
    return () => { this.watchers.delete(watcher); };
  }

  /**
   * Whether the PC still works on the send: it answers the request, keeps its message queued, or awaits its turn's end.
   * The send's replay receipt is kept for as long (pending.ts prunePi), however long that takes.
   */
  active(key: string): boolean {
    const entry = this.entries.get(key);
    return entry !== undefined && this.live(entry);
  }

  private live({ receipt, row, parked }: Entry): boolean {
    return receipt.state === "sent" || receipt.state === "started" || (receipt.state === "accepted" && row !== undefined && !parked);
  }

  /** The send no longer follows a queue row. A row a later send was accepted under stays that send's. */
  private leaveRow(key: string, entry: Entry): void {
    if (entry.row !== undefined && this.rows.get(entry.row) === key) this.rows.delete(entry.row);
    delete entry.row;
  }

  private forget(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.leaveRow(key, entry);
    this.entries.delete(key);
  }

  /** Forgets the sends that ended, or wait for their user, longer ago than a replay receipt is kept: asked of, they are unknown. */
  private prune(): void {
    const ended = this.elapsed() - this.keepMs;
    for (const [key, entry] of this.entries) if (entry.at <= ended && !this.live(entry)) this.forget(key);
  }

  private set(key: string, entry: Entry, receipt: TaskReceipt): void {
    entry.receipt = receipt;
    entry.at = this.elapsed();
    this.changed(key);
    for (const watcher of this.watchers) watcher(receipt, key);
    if (entry.viewers === undefined) return;
    for (const client of this.clients) {
      if (!entry.viewers.has(client)) continue;
      const scope = this.scope(client, receipt.pane_id);
      if (scope !== undefined && taskKey(scope, receipt.pane_id, receipt.request_id) === key) this.tell(client, receipt);
    }
  }

  /** The key a send of `client` to `paneId` under command key `requestId` has its receipts by, when it has any. */
  keyOf(client: Client, paneId: string, requestId: string): string | undefined {
    const scope = this.scope(client, paneId);
    return scope === undefined ? undefined : taskKey(scope, paneId, requestId);
  }

  /** A submit is taken up. Whatever an earlier one under its key left is replaced: that one was refused or forgotten. */
  begin(key: string, pane_id: string, request_id: string): void {
    this.forget(key);
    if (this.entries.size >= this.limit) {
      // one the PC no longer works on makes room first
      let spare: string | undefined;
      for (const [other, entry] of this.entries) {
        spare ??= other;
        if (!this.live(entry)) { spare = other; break; }
      }
      this.forget(spare!);
    }
    this.entries.set(key, { receipt: { type: "task-receipt", pane_id, request_id, state: "sent" }, parked: false, at: this.elapsed() });
  }

  /**
   * The PC typed the message, or keeps it as the queue row `row`. That row may be on its way before its send is answered
   * (`inFlight`), or, for a message the page sent again, have been left uncertain by a try that is over.
   */
  accepted(key: string, row?: Pick<PendingMessage, "id" | "state">, inFlight = false): void {
    const entry = this.entries.get(key);
    if (entry?.receipt.state !== "sent") return;
    if (row !== undefined) {
      entry.row = row.id;
      entry.parked = row.state === "held";
      entry.flying = inFlight;
      this.rows.set(row.id, key);
    }
    this.set(key, entry, { ...entry.receipt, state: "accepted", accepted_at: Date.now() });
    if (row !== undefined) this.listed(key, entry, row.state);
  }

  /** The message went with no turn the agent names (typed into the terminal): the PC does not see how it ends. */
  typed(key: string): void {
    this.accepted(key);
    if (this.entries.get(key)?.receipt.state === "accepted") this.report(key, "outcome_unknown");
  }

  /** The agent took the message as the turn `task`: the send ends as that turn does. */
  started(key: string, task: HarnessTask): void {
    this.accepted(key);
    const entry = this.entries.get(key);
    if (entry?.receipt.state !== "accepted") return;
    this.leaveRow(key, entry);
    this.set(key, entry, { ...entry.receipt, state: "started", turn_id: task.id, started_at: Date.now() });
    // told to the send it started under, not to another one this key was used for since
    const end = (outcome: TaskOutcome): void => { if (this.entries.get(key) === entry) this.report(key, outcome); };
    void task.outcome.then(end, () => end("outcome_unknown"));
  }

  dispatched(row: string, task: HarnessTask): void {
    const key = this.rows.get(row);
    if (key !== undefined) this.started(key, task);
  }

  /** The row's message went, or may have, with no turn the agent named (a held copy typed again from its page). */
  gone(row: string): void {
    const key = this.rows.get(row);
    if (key !== undefined) this.report(key, "outcome_unknown");
  }

  /** The row's try to reach the agent is over: one left uncertain by it, with no turn named, is unknown from here. */
  settled(row: string): void {
    const key = this.rows.get(row);
    const entry = key === undefined ? undefined : this.entries.get(key);
    if (key === undefined || entry === undefined) return;
    entry.flying = false;
    if (entry.unsure) this.report(key, "outcome_unknown");
  }

  /** How the send ended. Only the first end told counts. */
  report(key: string, state: TaskOutcome): void {
    const entry = this.entries.get(key);
    if (!entry || entry.receipt.reported_at !== undefined) return;
    this.leaveRow(key, entry);
    this.set(key, entry, { ...entry.receipt, state, reported_at: Date.now() });
  }

  /**
   * The queue listed one owner's rows of a pane, and named those that went. A row discarded before it went is a
   * cancelled send. One typed or consumed went with no turn the agent names, and an uncertain one may have: unknown.
   * A row that went as a turn left this list when that turn started, and ends with it. One listed uncertain while it is
   * on its way (its page left meanwhile) waits for that try to settle: the agent may still answer with its turn.
   */
  queue(messages: readonly PendingMessage[], removed: readonly PendingRemoval[] = []): void {
    for (const { id, outcome } of removed) {
      const key = this.rows.get(id);
      if (key !== undefined) this.report(key, outcome === "discarded" ? "cancelled" : "outcome_unknown");
    }
    for (const { id, state } of messages) {
      const key = this.rows.get(id);
      const entry = key === undefined ? undefined : this.entries.get(key);
      if (key === undefined || entry === undefined) continue;
      this.listed(key, entry, state);
    }
  }

  private listed(key: string, entry: Entry, state: PendingMessage["state"]): void {
    if (state === "uncertain" && !entry.flying) { this.report(key, "outcome_unknown"); return; }
    entry.unsure = state === "uncertain";
    entry.flying = state === "sending" || entry.unsure;
    if (entry.parked === (state === "held")) return;
    entry.parked = state === "held";
    entry.at = this.elapsed();
    this.changed(key);
  }

  /** Answers a task-lookup, and tells this connection each later state of that send. A send it does not know is unknown. */
  lookup(client: Client, pane_id: string, request_id: string): void {
    this.prune();
    const scope = this.scope(client, pane_id);
    const entry = scope === undefined ? undefined : this.entries.get(taskKey(scope, pane_id, request_id));
    if (entry) (entry.viewers ??= new WeakSet()).add(client);
    this.tell(client, entry?.receipt ?? { type: "task-receipt", pane_id, request_id, state: "outcome_unknown" });
  }
}
