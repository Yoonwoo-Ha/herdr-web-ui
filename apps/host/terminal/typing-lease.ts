import type { LeaseEndReason, LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import type { Writer } from "./input-ledger.ts";

/**
 * A grant's or renewal's life. Its client counts it from when it sent the request, before the PC granted, so the
 * client's permission always runs out before the PC's count of it does.
 */
export const LEASE_TTL_MS = 1_500;
/** Slack for the two clocks' rates: past grant time + TTL + this, the client's permission has surely run out. */
export const LEASE_MARGIN_MS = 250;

/** Whether `writer` is `connection`'s own typing: the one writer a holder's lease never holds back. */
export const ownWrite = (writer: Writer, connection: string): boolean => writer.kind === "typing" && writer.connection === connection;

export interface LeaseClock { now(): number; after(ms: number, run: () => void): () => void }

const realClock: LeaseClock = {
  now: () => performance.now(),
  after: (ms, run) => { const timer = setTimeout(run, ms); timer.unref?.(); return () => clearTimeout(timer); },
};

/**
 * A write's place at the gate, from admission until its bytes were handed or never will be (`leave`), or until its
 * outcome turned unknown (`unsure`: its owner may still type it). Leaving twice is once.
 */
export interface Pass { leave(): void; unsure(): void }

type Tell = (frame: LeaseServerFrame) => void;

interface Holder {
  connection: string;
  seq: number;
  tell: Tell;
  stopExpiry: () => void;
  /** a revoke sent, waiting for the ack: the writers held behind it */
  revoke: { waiters: (() => void)[] } | null;
  /**
   * ended without the holder's own word (it left, its attach restarted, its carrier went): never renewed again, but its
   * permission may still be live, so other writers stay out until its ack, its release, or the bound
   */
  retired: boolean;
}

interface Gate {
  holder: Holder | null;
  passes: Set<{ writer: Writer }>;
  /** a write here ended with an unknown outcome: no grant until a fresh attach of the pane (`fresh`) */
  unsure: boolean;
}

/**
 * The typing lease of every pane this PC owns the attach of, and the write gate it guards (docs/terminal-input.md). One
 * holder per pane. While a lease is held, every other writer's bytes wait at `admit` (or are refused at `enter`) until
 * the holder acks a revoke or gives the lease back, or its permission has surely run out (its last grant or renewal +
 * LEASE_TTL_MS + LEASE_MARGIN_MS). Only those end the exclusion: any other ending (the holder left, its attach
 * restarted, its carrier went) stops renewals at once and keeps other writers out until one of them. No lease is
 * granted while another writer's bytes are admitted and not yet handed (a Pass not left, the holder's own included),
 * on a pane where a write's outcome is unknown, or while the server's fence holds (`fence`), so once granted no other
 * Ovis writer's byte reaches the pane before its holder was told and its permission was given up or ran out. The
 * holder's own typing never waits.
 */
export class TypingLeases {
  private readonly gates = new Map<string, Gate>();
  private seq = 0;
  /** writes and grants held back until a predecessor's grants on this runtime have surely run out (`fence`) */
  private fenced: { stop: () => void; waiters: (() => void)[] } | null = null;

  constructor(private readonly clock: LeaseClock = realClock) {}

  private gate(paneId: string): Gate {
    let gate = this.gates.get(paneId);
    if (gate === undefined) this.gates.set(paneId, gate = { holder: null, passes: new Set(), unsure: false });
    return gate;
  }

  private tidy(paneId: string, gate: Gate): void {
    if (gate.holder === null && gate.passes.size === 0 && !gate.unsure && this.gates.get(paneId) === gate) this.gates.delete(paneId);
  }

  /**
   * This server just took its runtime (one Ovis per herdr-core, S3): a predecessor that held it may have left a grant
   * this gate never saw, so every write and grant here waits until such a grant has surely run out. Bounded.
   */
  fence(): void {
    this.fenced?.stop();
    const fenced: { stop: () => void; waiters: (() => void)[] } = { stop: () => {}, waiters: this.fenced?.waiters ?? [] };
    this.fenced = fenced;
    fenced.stop = this.clock.after(LEASE_TTL_MS + LEASE_MARGIN_MS, () => {
      if (this.fenced !== fenced) return;
      this.fenced = null;
      for (const go of fenced.waiters.splice(0)) go();
    });
  }

  /**
   * Grants `connection` the pane's lease, or renews the one it holds (a fresh TTL from now), or tells it why not: another
   * holds it, its own was ended or is being revoked, another writer's bytes are admitted, a write's outcome is unknown,
   * or the fence holds. `id`, the request's own, comes back on the answer, so the client times the grant from that send.
   */
  request(paneId: string, connection: string, tell: Tell, id?: number): void {
    const gate = this.gate(paneId);
    const held = gate.holder;
    const asked = id === undefined ? {} : { id };
    const refused = held !== null || gate.unsure || this.fenced !== null || [...gate.passes].some((pass) => !ownWrite(pass.writer, connection));
    const renewal = held?.connection === connection && held.revoke === null && !held.retired && !gate.unsure && this.fenced === null;
    if (renewal) {
      this.expireAfterTtl(paneId, held);
      tell({ type: "lease-grant", pane_id: paneId, seq: held.seq, ttl_ms: LEASE_TTL_MS, ...asked });
      return;
    }
    if (refused) {
      tell({ type: "lease-end", pane_id: paneId, reason: "refused", ...asked });
      this.tidy(paneId, gate);
      return;
    }
    const holder: Holder = { connection, seq: ++this.seq, tell, stopExpiry: () => {}, revoke: null, retired: false };
    gate.holder = holder;
    this.expireAfterTtl(paneId, holder);
    tell({ type: "lease-grant", pane_id: paneId, seq: holder.seq, ttl_ms: LEASE_TTL_MS, ...asked });
  }

  /** The lease ends once the permission of its latest grant or renewal has surely run out: `timeout` if a writer waits. */
  private expireAfterTtl(paneId: string, holder: Holder): void {
    holder.stopExpiry();
    holder.stopExpiry = this.clock.after(LEASE_TTL_MS + LEASE_MARGIN_MS, () => {
      if (this.gates.get(paneId)?.holder !== holder) return;
      this.end(paneId, holder.retired ? null : holder.revoke === null ? "expired" : "timeout");
    });
  }

  /**
   * Ends the pane's lease without its holder's word: told at once and never renewed, but it keeps other writers out
   * until the holder's ack or release, or the bound, as its permission may still be live.
   */
  private retireHolder(paneId: string): void {
    const holder = this.gates.get(paneId)?.holder;
    if (holder == null || holder.retired) return;
    holder.retired = true;
    holder.tell({ type: "lease-end", pane_id: paneId, seq: holder.seq, reason: "ended" });
  }

  /**
   * Ends the pane's exclusion: the holder's own word, or its permission ran out. Tells it why (null: it gave the lease
   * back, acked, or was told already) and lets every waiting writer go.
   */
  private end(paneId: string, reason: LeaseEndReason | null): void {
    const gate = this.gates.get(paneId);
    const holder = gate?.holder;
    if (gate === undefined || holder == null) return;
    gate.holder = null;
    holder.stopExpiry();
    // the writers go before the holder is told: a tell can close its socket, and that close comes back here
    for (const go of holder.revoke?.waiters.splice(0) ?? []) go();
    if (reason !== null) holder.tell({ type: "lease-end", pane_id: paneId, seq: holder.seq, reason });
    this.tidy(paneId, gate);
  }

  private holds(paneId: string, connection: string, seq: number): boolean {
    const holder = this.gates.get(paneId)?.holder;
    return holder?.connection === connection && holder.seq === seq;
  }

  /**
   * `connection` ends its grant `seq` without saying it stopped (lease-leave: a forwarding PC whose browser went away,
   * which only that browser can speak for): as any ending but the holder's own word, never renewed, and others wait for
   * its bound (`retireHolder`).
   */
  retire(paneId: string, connection: string, seq: number): void {
    if (this.holds(paneId, connection, seq)) this.retireHolder(paneId);
  }

  release(paneId: string, connection: string, seq: number): void {
    if (this.holds(paneId, connection, seq)) this.end(paneId, null);
  }

  /** The holder answers the revoke of grant `seq`: it stopped drawing guesses. */
  ack(paneId: string, connection: string, seq: number): void {
    if (this.holds(paneId, connection, seq) && this.gates.get(paneId)?.holder?.revoke != null) this.end(paneId, null);
  }

  /**
   * `connection` left the pane (`paneId`) or every pane (a disconnect, observe mode, a suspended relay): its leases there
   * end, keeping others out until the bound (`retire`).
   */
  leave(connection: string, paneId?: string): void {
    for (const [pane, gate] of [...this.gates]) {
      if ((paneId === undefined || pane === paneId) && gate.holder?.connection === connection) this.retireHolder(pane);
    }
  }

  /** The pane's attach stopped taking input (restarting, held by another bridge, a fit being opened): its lease ends (`retire`). */
  endPane(paneId: string): void {
    this.retireHolder(paneId);
  }

  /** A fresh attach of the pane is ready: what an earlier write of unknown outcome might still do no longer counts. */
  fresh(paneId: string): void {
    const gate = this.gates.get(paneId);
    if (gate === undefined) return;
    gate.unsure = false;
    this.tidy(paneId, gate);
  }

  /** Whether `connection` holds the pane's lease and is being asked to give it back. */
  revoking(paneId: string, connection: string): boolean {
    const holder = this.gates.get(paneId)?.holder;
    return holder?.connection === connection && holder.revoke !== null;
  }

  /** Whether `writer`'s bytes may reach the pane without waiting: no fence, and no lease or its holder's own typing. */
  opens(paneId: string, writer: Writer): boolean {
    const holder = this.gates.get(paneId)?.holder;
    return this.fenced === null && (holder == null || ownWrite(writer, holder.connection));
  }

  /** Admits `writer` now, or null while another connection holds the pane's lease (wait with `admit`). */
  enter(paneId: string, writer: Writer): Pass | null {
    return this.opens(paneId, writer) ? this.pass(paneId, writer) : null;
  }

  /**
   * Admits `writer`, first revoking another connection's lease: once its holder acks, leaves, gives it back, or its
   * permission has surely run out (then the PC ends the lease, telling the holder `timeout`). Never longer, never refused.
   */
  admit(paneId: string, writer: Writer): Promise<Pass> {
    // held from now, the holder's own included: no one else is granted the lease while these bytes wait or go
    const pass = this.pass(paneId, writer);
    const { promise, resolve } = Promise.withResolvers<Pass>();
    this.past(paneId, writer, () => resolve(pass));
    return promise;
  }

  /** Lets `writer` past any active fence and the pane's lease (`go`): at once, or once exclusion ended. */
  private past(paneId: string, writer: Writer, go: () => void): void {
    if (this.fenced !== null) {
      this.fenced.waiters.push(() => this.past(paneId, writer, go));
      return;
    }
    const holder = this.gates.get(paneId)?.holder;
    if (holder == null || ownWrite(writer, holder.connection)) { go(); return; }
    const first = holder.revoke === null;
    // the waiter first: telling the holder can drop it at once (its socket closes), and that must let this write go;
    // re-checking `past` ensures a fence installed before `end()` still holds the writer until the fence expires.
    (holder.revoke ??= { waiters: [] }).waiters.push(() => this.past(paneId, writer, go));
    if (first) holder.tell({ type: "lease-revoke", pane_id: paneId, seq: holder.seq });
  }

  private pass(paneId: string, writer: Writer): Pass {
    const gate = this.gate(paneId);
    const entry = { writer };
    gate.passes.add(entry);
    const leave = (): boolean => {
      if (!gate.passes.delete(entry)) return false;
      this.tidy(paneId, gate);
      return true;
    };
    return {
      leave: () => { leave(); },
      unsure: () => { if (gate.passes.has(entry)) { gate.unsure = true; leave(); } },
    };
  }
}

export const typingLeases = new TypingLeases();
