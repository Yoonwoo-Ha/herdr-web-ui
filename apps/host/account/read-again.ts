/**
 * When a PC reads its account again before the periodic read (docs/account.md): soon after a read the account service did
 * not answer, and when the relay link is back after a loss, as after a wake. It imports no crypto, so that a model
 * (formal/account-read-again.tla.ts) can run it.
 */
import type { MuxClock } from "../../../packages/mux/relay-mux-engine.ts";
import { MAILBOX_PULL_MS } from "./service-refusal.ts";

/** The pause after the first unanswered read; it doubles each time, and from MAILBOX_PULL_MS on the periodic read is enough. */
export const READ_AGAIN_FIRST_MS = 2_000;
/** A relay restart brings every PC's link back in the same second: each one's read waits up to this long, at random. */
export const LINK_BACK_SPREAD_MS = 2_000;

export interface ReadAgainPorts {
  clock(): MuxClock;
  /** One read that starts after this call, whatever is under way. Every read, whoever asked for it, is told to `ended`. */
  read(): void;
  readonly random: () => number;
}

export class ReadAgain {
  private unanswered = 0;
  /** The one read that is due. `back`: the link's return asked for it. */
  private armed: { readonly back: boolean; readonly cancel: () => void } | undefined;
  private stopped = false;

  constructor(private readonly ports: ReadAgainPorts) {}

  /** A read ended: `answered` by the account service or not. Not before `notBefore` may the next one start. */
  ended(answered: boolean, notBefore = Number.NEGATIVE_INFINITY): void {
    // the read the link's return asked for is due: one that began before it answers nothing for it
    if (this.stopped || this.armed?.back) return;
    if (answered) {
      this.unanswered = 0;
      this.disarm();
      return;
    }
    // never put off by another read that fails meanwhile
    if (this.armed) return;
    const pause = READ_AGAIN_FIRST_MS * 2 ** this.unanswered;
    if (pause >= MAILBOX_PULL_MS) return;
    this.unanswered++;
    this.arm(false, Math.max(pause * (0.5 + this.ports.random()), notBefore - this.ports.clock().now()));
  }

  /** The relay link is online again after a loss: what the account changed meanwhile did not reach this PC. */
  linkBack(): void {
    if (this.stopped) return;
    this.unanswered = 0;
    if (this.armed?.back) return;
    this.disarm();
    this.arm(true, LINK_BACK_SPREAD_MS * this.ports.random());
  }

  stop(): void {
    this.stopped = true;
    this.disarm();
  }

  private arm(back: boolean, ms: number): void {
    this.armed = { back, cancel: this.ports.clock().setTimeout(() => {
      this.armed = undefined;
      this.ports.read();
    }, ms) };
  }

  private disarm(): void {
    this.armed?.cancel();
    this.armed = undefined;
  }
}
