/**
 * The pane's wait list: keys typed while the pane cannot take them yet wait here, in order, and go to the pane once or
 * end as typing offline ends (held for review, never sent by itself afterwards). Two things start one:
 * - a tab taking back a pane it let go of for idleness (#712): the keys wait for the new attach, and go when it takes
 *   input within RESUME_INPUT_WAIT_MS (`flush`);
 * - a relay carrier that turned provisional in a resume (DESIGN 2.5 "Input and actions that were on their way", Q23,
 *   Sol4 M3): the keys wait for that attempt's proof, and go only in the one flush its notice starts, at a reading of
 *   the resume session's clock before the attempt's deadline and through the open input gate (relay-resume.ts
 *   releaseQueuedKeys). Anything else, the give-up, a refusal at the gate, the deadline, or the list's own timer (the
 *   earlier of its limit and that deadline), puts them in the held draft. Readiness never sends them.
 * A key typed at a masked prompt never waits: the caller sends it or refuses it at once.
 */
import { releaseQueuedKeys } from "../../../../packages/mux/relay-resume-policy.ts";
import { sendInOrder } from "./sendInOrder.ts";
import type { ResumeNotice } from "../../../../next/bridge/lib/transport.ts";

/** How long keys typed to take an idle pane back wait for its attach before they are held for review instead. */
export const RESUME_INPUT_WAIT_MS = 5_000;
/** How long held resume keys wait before showing a subtle holding hint and flagging a slow-resume trace. */
export const RESUME_HOLD_HINT_MS = 250;

/** The attempt a list waits for: its generation and its deadline on the resume session's clock, which `now` reads. */
interface AwaitedProof { readonly attempt: number; readonly deadline: number; readonly now: () => number }

interface Waiting<T> {
  readonly pane: string;
  readonly items: T[];
  readonly since: number;
  /** Explicit timestamp of previously captured type-ahead input; null for an empty list started before typing. */
  readonly capturedSince: number | null;
  readonly proof?: AwaitedProof;
  userCount: number;
  heldSince: number | null;
}

export interface HoldOutcome {
  readonly count: number;
  readonly waitedMs: number;
  readonly result: "ok" | "refused";
}

export interface WaitListPane<T> {
  current(): string | null;
  /** A masked prompt is on `pane`'s screen now: nothing of the list goes to its draft. */
  secretNow(pane: string): boolean;
  draftHeld(pane: string): boolean;
  /** Sends `typed` to `pane`; false when the gate refused it, which holds or tells it itself. */
  send(pane: string, typed: T): boolean;
  retain(pane: string, typed: T, secretNow: boolean): void;
  gateOpen(pane: string): boolean;
  now(): number;
  setTimer(run: () => void, ms: number): () => void;
  /** Whether `typed` came from the user (false for terminal query/focus replies, which must not trigger holding UX or trace). */
  isUserInput?: (typed: T) => boolean;
  /** Called once when the first user input item enters the wait list. */
  onHoldStart?: (count: number) => void;
  /** Called when a wait list that held user input finishes (flushed, refused, timed out, or dropped). */
  onHoldEnd?: (outcome: HoldOutcome) => void;
  /** Called with true once user input has waited past RESUME_HOLD_HINT_MS, and with false as soon as the hold ends. */
  onHoldHint?: (visible: boolean) => void;
}

export class PaneWaitList<T> {
  private waiting: Waiting<T> | null = null;
  private cancelTimer: (() => void) | null = null;
  private cancelHintTimer: (() => void) | null = null;
  private hintVisible = false;

  constructor(private readonly host: WaitListPane<T>) {}

  get pane(): string | null { return this.waiting?.pane ?? null; }
  get awaitingProof(): boolean { return this.waiting?.proof !== undefined; }

  /** Keeps `typed` behind what waits; false when nothing waits, or for a key typed at a masked prompt, which never waits. */
  push(typed: T, secret: boolean): boolean {
    if (this.waiting === null || secret) return false;
    this.waiting.items.push(typed);
    if (this.host.isUserInput?.(typed) ?? true) {
      this.waiting.userCount += 1;
      if (this.waiting.userCount === 1) {
        const now = this.host.now();
        this.waiting.heldSince = this.waiting.capturedSince ?? now;
        this.host.onHoldStart?.(1);
        if (this.host.onHoldHint) {
          const remaining = RESUME_HOLD_HINT_MS - (now - this.waiting.heldSince);
          if (remaining <= 0) {
            this.hintVisible = true;
            this.host.onHoldHint(true);
          } else {
            const current = this.waiting;
            this.cancelHintTimer = this.host.setTimer(() => {
              this.cancelHintTimer = null;
              if (this.waiting !== current || this.hintVisible) return;
              this.hintVisible = true;
              this.host.onHoldHint?.(true);
            }, remaining);
          }
        }
      }
    }
    return true;
  }

  private clearHint(): void {
    this.cancelHintTimer?.();
    this.cancelHintTimer = null;
    if (this.hintVisible) {
      this.hintVisible = false;
      this.host.onHoldHint?.(false);
    }
  }

  private finishHold(waiting: Waiting<T>, result: "ok" | "refused"): void {
    if (waiting.userCount === 0 || waiting.heldSince === null) return;
    const waitedMs = Math.max(0, Math.round(this.host.now() - waiting.heldSince));
    this.host.onHoldEnd?.({ count: waiting.userCount, waitedMs, result });
  }

  private takeRaw(): Waiting<T> | null {
    const waiting = this.waiting;
    this.waiting = null;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.clearHint();
    return waiting;
  }

  /** Ends the list; what waited for the pane on screen now, else null (another pane's keys go nowhere). */
  take(): Waiting<T> | null {
    const waiting = this.takeRaw();
    if (waiting === null) return null;
    if (waiting.pane !== this.host.current()) {
      this.finishHold(waiting, "refused");
      return null;
    }
    return waiting;
  }

  /** Ends the list as typing offline ends: its keys go to the held draft, in order. */
  fail(): void {
    const waiting = this.take();
    if (waiting === null) return;
    const secret = this.host.secretNow(waiting.pane);
    for (const typed of waiting.items) this.host.retain(waiting.pane, typed, secret);
    this.finishHold(waiting, "refused");
  }

  /** The new attach takes input: an idle pane's keys go, unless they waited too long. A resume's list waits for its proof. */
  flush(): void {
    if (this.waiting === null || this.waiting.proof !== undefined) return;
    const waiting = this.take();
    if (waiting === null) return;
    const late = this.host.now() - waiting.since > RESUME_INPUT_WAIT_MS;
    this.send(waiting, late || this.host.draftHeld(waiting.pane));
  }

  /** Starts a list for `pane`, ending one that waits already, with one timer: its own limit, or the attempt's deadline when earlier. */
  start(pane: string, since?: number, proof?: AwaitedProof): void {
    this.fail();
    const now = this.host.now();
    const startedAt = since ?? now;
    this.waiting = {
      pane,
      items: [],
      since: startedAt,
      capturedSince: since ?? null,
      userCount: 0,
      heldSince: null,
      ...proof ? { proof } : {},
    };
    const limit = RESUME_INPUT_WAIT_MS - (now - startedAt);
    this.cancelTimer = this.host.setTimer(() => { this.cancelTimer = null; this.fail(); },
      Math.max(0, proof ? Math.min(limit, proof.deadline - proof.now()) : limit));
  }

  /** A resume's notice for this pane's carrier. A notice of another attempt than the list's changes nothing. */
  carrier(notice: ResumeNotice): void {
    const pane = this.host.current();
    if (notice.state === "provisional") {
      // a pane with a held draft does not wait: its draft takes every later key
      if (pane !== null && !this.host.draftHeld(pane)) this.start(pane, undefined, notice);
      return;
    }
    if (this.waiting?.proof?.attempt !== notice.attempt) return;
    if (notice.state === "given-up") { this.fail(); return; }
    const waiting = this.take();
    if (waiting === null || waiting.proof === undefined) return;
    // the one release: a reading of the resume session's clock before anything is sent, and the gate as it is now
    const now = waiting.proof.now();
    const verdict = releaseQueuedKeys({ list: { attempt: waiting.proof.attempt, flushed: false },
      proven: { attempt: notice.attempt, deadline: waiting.proof.deadline }, gateOpen: this.host.gateOpen(waiting.pane), now });
    this.send(waiting, verdict === "hold");
  }

  dispose(): void {
    const waiting = this.takeRaw();
    if (waiting !== null) this.finishHold(waiting, "refused");
  }

  private send(waiting: Waiting<T>, held: boolean): void {
    const secret = this.host.secretNow(waiting.pane);
    let refused = held;
    sendInOrder(
      waiting.items,
      held,
      (typed) => {
        const sent = this.host.send(waiting.pane, typed);
        if (!sent && (this.host.isUserInput?.(typed) ?? true)) refused = true;
        return sent;
      },
      (typed) => {
        if (this.host.isUserInput?.(typed) ?? true) refused = true;
        this.host.retain(waiting.pane, typed, secret);
      },
    );
    this.finishHold(waiting, refused ? "refused" : "ok");
  }
}
