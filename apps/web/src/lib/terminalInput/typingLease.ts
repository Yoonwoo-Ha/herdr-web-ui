/**
 * This page's side of the panes' typing leases (packages/protocol/typing-lease.ts, docs/terminal-input.md): the
 * permission to draw typing ahead of its echo (predict.ts). While the page holds a pane's lease, the PC holds every other
 * Ovis writer's bytes at its write gate until the page acks a revoke, gives the lease back, or its permission has surely
 * run out.
 *
 * One connection's leases have one owner, SessionLeases: it alone reads the connection's lease frames and routes each to
 * the pane it names, with request ids unique across every pane, terminal and connection of the page, so a terminal never
 * answers another's grant or revoke. The terminals showing a pane draw its guesses (LeaseDrawer): when its permission
 * goes, each of them erases, and the ack or the release goes once every one of them drew the frame without the guesses.
 *
 * The first key a line editor's guesses could start with asks for a pane's lease, and so does a fresh prompt a terminal
 * may draw guesses at, so that its first key already holds it. How long it is wanted, and by which terminal, is the
 * LeaseDemand's (leaseDemand.ts); while it is wanted it is renewed in time, keys or none: once less than half its time or
 * two of its round trips is left, one request at a time, each with an id its answer must name. Once nothing wants it, it
 * goes back. A grant answering anything else, or one whose time already ran out when it comes, grants nothing. A grant
 * lasts its `ttl_ms` from this page's send of the request it answers, on the elapsed clock, checked each time a guess
 * would be drawn and before each renewal: so the page's permission always ends before the PC's count of it, whatever
 * keeps it wanted, and one whose clocks parted is given back, never renewed. Giving the permission up in any way (it ran
 * out, nothing wants it any more, the page put away, the clocks parted, the connection or its carrier lost, a revoke)
 * forgets the request still open and what wanted it, and nothing is asked again until the ack or release went and a key
 * or a prompt asks; a request unanswered past a grant's life is given up too. The page put away (hidden, frozen, hidden
 * away), the elapsed and wall clocks parting (the elapsed one may stand still while the page sleeps), and the connection
 * or its carrier lost end every permission at once.
 */
import type { LeaseClientFrame, LeaseServerFrame } from "../../../../../packages/protocol/typing-lease.ts";
import type { ServerMessage } from "../../../../../packages/protocol/protocol.ts";
import type { CarrierNotice } from "../connectionState.ts";
import { pageTimers, type ReadTimers } from "../secretScreen.ts";
import { GRANT_LIFE_MS, LeaseDemand, type LeaseWant } from "./leaseDemand.ts";

/** the elapsed clock (`now`) the permission is counted on, and the wall clock it is checked against */
export interface LeaseTimers extends ReadTimers { wall(): number }
export const pageLeaseTimers: LeaseTimers = { ...pageTimers, wall: () => Date.now() };

/** where a page says it is put away: the document's visibilitychange and freeze, the window's pagehide */
export interface LeasePage {
  readonly document: EventTarget & { readonly visibilityState: DocumentVisibilityState };
  readonly window: EventTarget;
}

/** a terminal that may draw a pane's guesses: the pane it shows now, and the erase that `then` waits for */
export interface LeaseDrawer { pane(): string | null; lose(then?: () => void): void }

/**
 * one connection: a frame for the PC sent now (false when it cannot go), and its lease frames and its end as they come:
 * `closed` when the socket went (the next one is a new connection, whose PC may number grants anew), else its carrier
 */
export interface LeaseLink {
  send(frame: LeaseClientFrame): boolean;
  listen(frame: (frame: LeaseServerFrame) => void, ended: (closed?: boolean) => void): () => void;
}

/** how far the elapsed and wall clocks may part between a send and a use before the elapsed one is not trusted */
const CLOCK_SLIP_MS = 100;
/** request ids, unique across every pane, terminal and connection of the page */
let lastId = 0;

interface Sent { readonly id: number; readonly at: number; readonly wall: number }
interface Grant { readonly seq: number; readonly from: Sent; readonly until: number }
interface PanePorts {
  send(frame: LeaseClientFrame): boolean;
  /** a send bound to the connection open now: once it closed, the send goes nowhere, never on the next connection */
  bound(): (frame: LeaseClientFrame) => boolean;
  lost(then?: () => void): void;
}

/** one pane's lease on one connection (made by SessionLeases) */
export class TypingLease {
  private asked: Sent | null = null;
  private grant: Grant | null = null;
  /** the grant whose ack or release waits for the guesses' erase: nothing is asked meanwhile */
  private going: number | null = null;
  /**
   * The highest grant this connection gave back (released, acked, or returned unasked): the PC renews a grant under the
   * same seq and numbers new ones higher, so no grant at or below it is ever taken, whichever request it answers.
   */
  private given = 0;
  private expiry: unknown = null;
  /** which terminals want the lease, and until when */
  private readonly demand = new LeaseDemand(this);
  /** the smoothed time from this lease's requests to their grants: renewals leave early enough to land in time */
  private rtt: number | null = null;
  /** gives the lease back once nothing wants it, and renews the one held in time while something does */
  private keeper: unknown = null;

  constructor(readonly pane: string, private readonly ports: PanePorts, private readonly timers: LeaseTimers) {}

  /** a guess may be drawn now: the grant's time has not run out, on clocks that still agree */
  held(): boolean {
    const grant = this.grant;
    if (grant === null) return false;
    if (this.timers.now() < grant.until && !this.slipped(grant.from)) return true;
    this.giveBack();
    return false;
  }

  /** a key `by` sent: one that `asks` (the line editor's guesses start or go on with it) asks for the lease or renews it */
  typing(by: LeaseWant, asks: boolean): void {
    const now = this.timers.now();
    if (this.demand.key(by, now, asks)) this.ask(now);
    this.keep();
  }

  /** `by` saw its latest key echoed */
  echoed(by: LeaseWant): void {
    this.demand.echoed(by, this.timers.now());
    this.keep();
  }

  /** `by` shows a fresh prompt: asks for the lease ahead of its first key there */
  prompted(by: LeaseWant): void {
    const now = this.timers.now();
    if (this.demand.prompt(by, now)) this.ask(now);
    this.keep();
  }

  /** a terminal may have stopped qualifying: what is wanted is weighed again now */
  recheck(): void { this.keep(); }

  receive(frame: LeaseServerFrame): void {
    switch (frame.type) {
      case "lease-grant": this.granted(frame); return;
      case "lease-revoke":
        if (this.grant?.seq === frame.seq) this.forget();
        this.surrender(frame.seq, { type: "lease-ack", pane_id: this.pane, seq: frame.seq });
        return;
      case "lease-end": {
        const answers = frame.id !== undefined && frame.id === this.asked?.id;
        if (answers) this.asked = null;
        if (this.grant === null || !(answers || frame.seq === this.grant.seq)) return;
        this.forget();
        this.ports.lost();
        return;
      }
    }
  }

  /** the carrier lost, the page put away: the permission ends now */
  drop(): void { this.giveBack(); }

  /** the connection closed: the guesses go, and nothing is sent, as the PC already ended every lease of it */
  closed(): void {
    this.going = null;
    const held = this.grant !== null;
    this.forget();
    if (held) this.ports.lost();
  }

  /** nobody draws the pane's guesses any more: the lease goes back at once */
  dispose(): void {
    const grant = this.grant;
    this.forget();
    if (grant !== null) this.ports.send({ type: "lease-release", pane_id: this.pane, seq: grant.seq });
  }

  private granted(frame: Extract<LeaseServerFrame, { type: "lease-grant" }>): void {
    const sent = this.asked;
    if (sent !== null && frame.id === sent.id) {
      this.asked = null;
      const now = this.timers.now();
      if (!this.slipped(sent) && frame.seq > this.given && now < sent.at + frame.ttl_ms) {
        this.disarm();
        this.rtt = this.rtt === null ? now - sent.at : this.rtt * 7 / 8 + (now - sent.at) / 8;
        const grant: Grant = { seq: frame.seq, from: sent, until: sent.at + frame.ttl_ms };
        this.grant = grant;
        this.expiry = this.timers.setTimeout(() => { this.expiry = null; if (this.grant === grant) this.giveBack(); },
          Math.max(0, grant.until - now));
        // nothing may want it any more (the terminal that asked stopped qualifying while it was asked for): it goes back
        this.keep();
        return;
      }
    }
    // anything else grants nothing, a grant already run out when it comes included. A grant neither held here nor given back already goes back now, and a request still
    // open goes with it: the PC may renew this very seq for it before the release arrives, and the next request leaves
    // after the release
    if (frame.seq === this.grant?.seq || frame.seq <= this.given) return;
    this.asked = null;
    this.given = frame.seq;
    this.ports.send({ type: "lease-release", pane_id: this.pane, seq: frame.seq });
  }

  /** this page ends its permission: the guesses go first, then the lease goes back to the PC */
  private giveBack(): void {
    const grant = this.grant;
    this.forget();
    if (grant !== null) this.surrender(grant.seq, { type: "lease-release", pane_id: this.pane, seq: grant.seq });
  }

  /** `frame` (an ack or a release of grant `seq`) goes once the guesses are erased; nothing is asked until it went */
  private surrender(seq: number, frame: LeaseClientFrame): void {
    this.going = seq;
    this.given = Math.max(this.given, seq);
    const send = this.ports.bound();
    this.ports.lost(() => {
      if (this.going === seq) this.going = null;
      send(frame);
    });
  }

  /** no grant, no request open, and nothing wanting one: what was asked before can grant nothing now */
  private forget(): void {
    this.grant = null;
    this.asked = null;
    this.disarm();
    this.demand.clear();
    if (this.keeper !== null) this.timers.clearTimeout(this.keeper);
    this.keeper = null;
  }

  /** asks for the lease, or renews the one held once its renewal is due; one request at a time, none while one goes back */
  private ask(now: number): void {
    if (this.going !== null) return;
    // a grant that ran out, or whose clocks parted, is given back with what wanted it: never renewed
    if (this.grant !== null && !this.held()) return;
    if (this.asked !== null) {
      if (now - this.asked.at < GRANT_LIFE_MS) return;
      this.asked = null;
    }
    const grant = this.grant;
    if (grant !== null && now < this.renewal(grant)) return;
    const sent: Sent = { id: ++lastId, at: now, wall: this.timers.wall() };
    if (this.ports.send({ type: "lease-request", pane_id: this.pane, id: sent.id })) this.asked = sent;
  }

  /** when a renewal of `grant` leaves: less than half its life left, or less than two round trips, whichever comes first */
  private renewal(grant: Grant): number {
    return grant.until - Math.max((grant.until - grant.from.at) / 2, 2 * (this.rtt ?? 0));
  }

  /**
   * One timer: the lease goes back once nothing wants it (what no longer qualifies let go first), and the one held is
   * renewed in time until then (a renewal due already leaves now; one that could not leave waits for a key, as the
   * connection is down).
   */
  private keep(): void {
    if (this.keeper !== null) this.timers.clearTimeout(this.keeper);
    this.keeper = null;
    const now = this.timers.now();
    const until = this.demand.until();
    if (now >= until) {
      this.giveBack();
      return;
    }
    const grant = this.grant;
    if (grant !== null) {
      this.ask(now);
      // it ran out or its clocks parted: given back with what wanted it
      if (this.grant !== grant) return;
    }
    const renew = grant !== null && this.asked === null && this.going === null ? this.renewal(grant) : Infinity;
    this.keeper = this.timers.setTimeout(() => { this.keeper = null; this.keep(); },
      Math.max(0, Math.min(until, renew > now ? renew : Infinity) - now));
  }

  private disarm(): void {
    if (this.expiry !== null) this.timers.clearTimeout(this.expiry);
    this.expiry = null;
  }

  private slipped(from: Sent): boolean {
    return Math.abs((this.timers.now() - from.at) - (this.timers.wall() - from.wall)) > CLOCK_SLIP_MS;
  }
}

/** Every pane's lease on one connection, the one reader of its lease frames, and the terminals that draw its guesses. */
export class SessionLeases {
  private readonly panes = new Map<string, TypingLease>();
  private readonly drawers = new Set<LeaseDrawer>();
  private readonly unlisten: () => void;
  /** counts the connection's closes: a deferred send made before one goes nowhere */
  private connection = 0;

  constructor(private readonly link: LeaseLink, private readonly timers: LeaseTimers, page: LeasePage, private readonly emptied: () => void = () => {}) {
    const hidden = (): void => { if (page.document.visibilityState === "hidden") this.drop(); };
    const away = (): void => this.drop();
    const stop = link.listen((frame) => this.receive(frame), (closed) => {
      if (closed !== true) { this.drop(); return; }
      // an ack or release still waiting for an erase was this connection's: it never goes on the next one, whose server
      // may number grants anew. The guesses still go, and the next connection starts its leases afresh
      this.connection++;
      for (const lease of this.panes.values()) lease.closed();
      this.panes.clear();
    });
    page.document.addEventListener("visibilitychange", hidden);
    page.document.addEventListener("freeze", away);
    page.window.addEventListener("pagehide", away);
    this.unlisten = () => {
      stop();
      page.document.removeEventListener("visibilitychange", hidden);
      page.document.removeEventListener("freeze", away);
      page.window.removeEventListener("pagehide", away);
    };
  }

  lease(pane: string): TypingLease {
    let lease = this.panes.get(pane);
    if (lease === undefined) {
      lease = new TypingLease(pane, {
        send: (frame) => this.link.send(frame),
        bound: () => { const connection = this.connection; return (frame) => connection === this.connection && this.link.send(frame); },
        lost: (then) => this.lose(pane, then),
      }, this.timers);
      this.panes.set(pane, lease);
    }
    return lease;
  }

  /** a terminal that draws guesses; once the last one goes, every lease goes back and the connection is let go of */
  attach(drawer: LeaseDrawer): () => void {
    this.drawers.add(drawer);
    return () => {
      if (!this.drawers.delete(drawer) || this.drawers.size > 0) return;
      this.unlisten();
      for (const lease of this.panes.values()) lease.dispose();
      this.panes.clear();
      this.emptied();
    };
  }

  /** a pane nobody here asked for has nothing drawn: its grant goes back and its revoke is acked at once */
  private receive(frame: LeaseServerFrame): void {
    const lease = this.panes.get(frame.pane_id);
    if (lease !== undefined) { lease.receive(frame); return; }
    switch (frame.type) {
      case "lease-grant": this.link.send({ type: "lease-release", pane_id: frame.pane_id, seq: frame.seq }); return;
      case "lease-revoke": this.link.send({ type: "lease-ack", pane_id: frame.pane_id, seq: frame.seq }); return;
      case "lease-end": return;
    }
  }

  private drop(): void {
    for (const lease of this.panes.values()) lease.drop();
  }

  /** every terminal showing `pane` erases its guesses; `then` runs once all of them drew the frame without them */
  private lose(pane: string, then?: () => void): void {
    const showing = [...this.drawers].filter((drawer) => drawer.pane() === pane);
    if (then === undefined) { for (const drawer of showing) drawer.lose(); return; }
    let left = showing.length;
    if (left === 0) { then(); return; }
    for (const drawer of showing) drawer.lose(() => { if (--left === 0) then(); });
  }
}

/** a connection's frames and its end, as SessionLeases reads them (HerdrSocket) */
export interface LeaseSocket {
  sendLease(frame: LeaseClientFrame): boolean;
  on(handler: (message: ServerMessage) => void): () => void;
  onDisconnect(handler: () => void): () => void;
  onCarrier(handler: (notice: CarrierNotice) => void): () => void;
  onCarrierLost(handler: () => void): () => void;
}

const sessions = new WeakMap<LeaseSocket, SessionLeases>();

/** The leases of `socket`'s connection, made by the first terminal that asks, with its clocks; let go of with the last. */
export function sessionLeases(socket: LeaseSocket, timers: LeaseTimers = pageLeaseTimers, page?: LeasePage): SessionLeases {
  const known = sessions.get(socket);
  if (known !== undefined) return known;
  const link: LeaseLink = {
    send: (frame) => socket.sendLease(frame),
    listen: (frame, ended) => {
      const stops = [
        socket.on((message) => { if (message.type === "lease-grant" || message.type === "lease-revoke" || message.type === "lease-end") frame(message); }),
        socket.onDisconnect(() => ended(true)),
        socket.onCarrierLost(() => ended()),
        socket.onCarrier((notice) => { if (notice.state !== "up") ended(); }),
      ];
      return () => { for (const stop of stops) stop(); };
    },
  };
  const leases = new SessionLeases(link, timers, page ?? { document, window }, () => { sessions.delete(socket); });
  sessions.set(socket, leases);
  return leases;
}
