/**
 * Channels to a PC's bridge opened ahead of the requests that will use them (bridge-channel.ts bridgeAdapter). Each request
 * goes on a channel of its own, and opening one takes two round trips to that PC, SSH's channel and the handshake, before
 * the request's own. A request that finds a spare waits for its own round trip alone.
 */

export interface ChannelHandlers { onMessage(data: string | ArrayBuffer): void; onClose(): void }

/** A channel being opened: `channel` is there once its handshake is done, and fails when it cannot be; `cancel` ends the try. */
export interface Opening<Channel> { readonly channel: Promise<Channel>; cancel(): void }

export interface SpareClock { now(): number; after(ms: number, run: () => void): () => void }

/** how many are kept for the next requests, the ones still opening among them */
export const SPARES = 2;
/**
 * How old a spare may be when a request takes it, counted from when its opening began. The server behind the bridge closes
 * a connection nothing was asked on: after 8 s at the earliest on Bun 1.3, 9 s on 1.4, 11 s on 1.5. A request sent as that
 * close is on its way would be lost, so 2 s are left for it to arrive. Longer than the 5 s between two reads of a
 * connected PC's session (machines.ts `poll`), so that each read finds a spare and leaves one for whoever comes next.
 */
export const SPARE_MS = 6_000;

const systemClock: SpareClock = {
  // the time of day: a timer, and performance.now(), stand still while this PC sleeps
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

interface Spare<Channel> { readonly since: number; channel: Channel | null; taker: ChannelHandlers | null; end(): void; stopTimer(): void }

/**
 * The spares of one adapter. A request alone has any opened: one takes at most one spare and leaves up to SPARES for the
 * next, and what is not taken in SPARE_MS is closed, with none in its place. A spare is handed out once, and never one
 * that ended or on which the bridge said something unasked. Whoever takes it writes its request there and nowhere else:
 * the bridge may have read a request whose channel ended without an answer.
 */
export class SpareChannels<Channel extends { close(): void }> {
  private readonly spares: Spare<Channel>[] = [];
  private stopped = false;
  constructor(private readonly open: (handlers: ChannelHandlers) => Opening<Channel>, private readonly clock: SpareClock = systemClock) {}

  /** An open channel that carried nothing yet, whose messages and end go to `taker` from now on; null when none is ready. */
  take(taker: ChannelHandlers): Channel | null {
    const now = this.clock.now();
    // by their age, not left to their timers: a PC that slept wakes before those have run out
    for (const spare of [...this.spares]) if (now - spare.since >= SPARE_MS) this.letGo(spare);
    const ready = this.spares.find(({ channel }) => channel !== null);
    if (ready) {
      this.remove(ready);
      ready.taker = taker;
    }
    while (!this.stopped && this.spares.length < SPARES) this.openOne();
    return ready?.channel ?? null;
  }

  /** The PC is gone: every spare ends, one still opening too, and none is opened again. */
  stop(): void {
    this.stopped = true;
    for (const spare of [...this.spares]) this.letGo(spare);
  }

  private openOne(): void {
    const spare: Spare<Channel> = { since: this.clock.now(), channel: null, taker: null, end: () => {}, stopTimer: this.clock.after(SPARE_MS, () => this.letGo(spare)) };
    this.spares.push(spare);
    const opening = this.open({
      onMessage: (data) => { if (spare.taker) spare.taker.onMessage(data); else this.letGo(spare); },
      onClose: () => { if (spare.taker) spare.taker.onClose(); else this.letGo(spare); },
    });
    spare.end = () => opening.cancel();
    void opening.channel.then((channel) => {
      // let go as it opened
      if (!this.spares.includes(spare)) { channel.close(); return; }
      spare.channel = channel;
      spare.end = () => channel.close();
    }, () => this.letGo(spare));
  }
  private remove(spare: Spare<Channel>): boolean {
    const at = this.spares.indexOf(spare);
    if (at < 0) return false;
    this.spares.splice(at, 1);
    spare.stopTimer();
    return true;
  }
  private letGo(spare: Spare<Channel>): void { if (this.remove(spare)) spare.end(); }
}
