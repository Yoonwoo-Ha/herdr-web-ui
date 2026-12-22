/**
 * A relay session that outlives its carrier (docs/relay.md "Resume"). The adapter sits between the secure channel and
 * the MuxEngine, which is not edited: it owns the engine's `send`, keeps a copy of every counted frame until the peer
 * acknowledged it, counts the frames that decrypt on the session's carriers, and parks and freezes the engine while no
 * carrier is confirmed. On a new carrier the two ends tell each other what they received, and each sends again exactly
 * what the other has not got: no stream closes, no `attach` is sent and nothing is painted again.
 *
 * Also here: the client's attempts and lanes (one generation per attempt, a request of its own on each lane, one answer
 * taken, the provisional carrier until the PC's first record, one deadline checked where an answer and a first record
 * are handled), and two pure rules that the web transport calls: which attempt comes next, and whether keys that
 * waited in a pane go out.
 */
import type { ResumeAnswer, ResumeClient, ResumeAttempt, ResumeLane, ResumeRefusalCode, ResumeTrafficKeys } from "../crypto/resume-keys.ts";
import { MUX_FLIGHT } from "./relay-mux-engine.ts";
import type { MuxClock, MuxEngine } from "./relay-mux-engine.ts";
import { decodeFrame, encodeFrame, FrameType } from "./relay-mux.ts";
import {
  relayHintOf,
  RESUME_UNKNOWN_SESSION_CODE,
  type AttemptReport,
  type DirectLaneState,
  type LaneEnd,
  type LaneReport,
  type RelayHint,
} from "./relay-resume-policy.ts";
export {
  attemptCut,
  attemptMissed,
  attemptReached,
  nextResumeStep,
  relayHintOf,
  releaseQueuedKeys,
  unknownSession,
  type AttemptReport,
  type DirectLaneState,
  type LaneEnd,
  type LaneReport,
  type RelayHint,
  type ResumeStep,
  type SuspensionUse,
} from "./relay-resume-policy.ts";

/** One attempt of the client, its answer and its proof together, from one reading of its clock. */
export const RESUME_ANSWER_MS = 5_000;
/** How long the PC keeps a carrier it accepted a resume on before that carrier is confirmed. */
export const RESUME_CONFIRM_MS = 5_000;
/** On thaw every pending timer of the session gets at least this much of its time left. */
export const RESUME_TIMER_GRACE_MS = 10_000;
/** The PC's resume window by default (WELCOME `resume_window_ms`). */
export const RESUME_WINDOW_MS = 300_000;
/**
 * The most frames the adapter keeps for one direction. A resume sends them again at once, and the peer's engine takes
 * at most its frame bucket's burst in one go (relay-mux-engine.ts, `frameBucket`: 4096 a second, 8192 at once), with
 * one token for the adapter's own receipt and one for the peer's record. Past it the session is not resumable.
 */
export const RESUME_MAX_FRAMES = 8_192 - 2;

type CancelTimer = () => void;


/**
 * A MuxClock over `base` that stops while frozen: `now()` does not advance, and pending timers keep their remaining
 * time. On thaw every pending timer gets at least `grace` of time left.
 */
export class ResumeClock implements MuxClock {
  private frozenAt: number | undefined;
  private offset = 0;
  private readonly timers = new Set<{ readonly callback: () => void; due: number; cancel: CancelTimer | undefined }>();

  constructor(private readonly base: MuxClock) {}

  get frozen(): boolean { return this.frozenAt !== undefined; }

  now(): number { return (this.frozenAt ?? this.base.now()) - this.offset; }

  setTimeout(callback: () => void, milliseconds: number): CancelTimer {
    const timer = { callback, due: this.now() + milliseconds, cancel: undefined as CancelTimer | undefined };
    this.timers.add(timer);
    if (!this.frozen) this.schedule(timer, milliseconds);
    return () => {
      timer.cancel?.();
      this.timers.delete(timer);
    };
  }

  freeze(): void {
    if (this.frozen) return;
    this.frozenAt = this.base.now();
    for (const timer of this.timers) {
      timer.cancel?.();
      timer.cancel = undefined;
    }
  }

  /** Runs time again, and returns how long it stood still. */
  thaw(grace = RESUME_TIMER_GRACE_MS): number {
    if (this.frozenAt === undefined) return 0;
    const stood = this.base.now() - this.frozenAt;
    this.offset += stood;
    this.frozenAt = undefined;
    const now = this.now();
    for (const timer of this.timers) {
      const remaining = Math.max(timer.due - now, grace);
      timer.due = now + remaining;
      this.schedule(timer, remaining);
    }
    return stood;
  }

  private schedule(timer: { readonly callback: () => void; due: number; cancel: CancelTimer | undefined }, milliseconds: number): void {
    timer.cancel = this.base.setTimeout(() => {
      this.timers.delete(timer);
      timer.callback();
    }, milliseconds);
  }
}


/** Where the adapter writes: a secure channel's send, which encrypts before it returns. */
export interface ResumeCarrier {
  send(data: ArrayBuffer): Promise<void>;
}

/** The frames that count: every type but RECEIVED, and the final SESSION_ERROR the engine sends uncounted. */
const counted = (bytes: Uint8Array): boolean => bytes[1] !== FrameType.RECEIVED && bytes[1] !== FrameType.SESSION_ERROR;

/** A record that decodes as a mux RECEIVED frame: the only first record a resumed carrier takes as the other end's receipt or proof. */
export function isReceipt(data: string | ArrayBuffer): boolean {
  if (typeof data === "string") return false;
  try { return decodeFrame(new Uint8Array(data)).type === FrameType.RECEIVED; } catch { return false; }
}

/** A RECEIVED frame that carries `count`. */
export function receiptFrame(count: bigint): Uint8Array {
  return encodeFrame({ type: FrameType.RECEIVED, flags: 0, stream_id: 0, payload: count });
}

/**
 * Between one session's secure channels and its MuxEngine. Give the engine `send` and `clock`, call `inbound` for every
 * record as it decrypts, and `bind` the engine once it exists.
 */
export class ResumeAdapter {
  readonly clock: ResumeClock;
  private engine: MuxEngine | undefined;
  private carrier: ResumeCarrier | undefined;
  private readonly copies: { readonly n: bigint; readonly bytes: Uint8Array }[] = [];
  private copyBytes = 0;
  private submittedCount = 0n;
  private receivedCount = 0n;
  private readonly parked: { resolve: () => void; reject: (error: Error) => void }[] = [];
  private keeping: boolean;
  private ended = false;

  /**
   * `keep`: copy counted frames from the start (an end that may make the session resumable); a session that is not
   * resumable writes straight to its carrier, and a failed write fails the engine as before. `lost`: a write to the live
   * carrier failed while copies are kept; the owner treats it as a lost carrier. `overflowed`: the copies passed the
   * engine's flight and were dropped, so the session must not be resumed; the owner ends its resumability.
   */
  constructor(base: MuxClock, keep: boolean, private readonly lost: () => void = () => {},
    private readonly overflowed: () => void = () => {}) {
    this.clock = new ResumeClock(base);
    this.keeping = keep;
  }

  bind(engine: MuxEngine, carrier: ResumeCarrier): void {
    // a resume sends the proof, the receipt and every kept frame at once: one burst of the peer's must take them
    if (RESUME_MAX_FRAMES + 2 > engine.receiveBurst) throw new Error("A resume's flight does not fit the peer's receive burst");
    this.engine = engine;
    this.carrier = carrier;
  }

  /** Copies are kept, and a lost carrier parks the engine instead of failing it. */
  get resumable(): boolean { return this.keeping && !this.ended; }

  /** The carrier frames go to, while one is live. */
  get live(): boolean { return this.carrier !== undefined; }

  get received(): bigint { return this.receivedCount; }
  get submitted(): bigint { return this.submittedCount; }
  /** Frames kept for sending again, for tests and limits. */
  get kept(): number { this.prune(); return this.copies.length; }

  /** The three counts a resume message carries and checks. */
  counts(): { acknowledged: bigint; received: bigint; submitted: bigint } {
    return { acknowledged: this.engine?.stats.acknowledged ?? 0n, received: this.receivedCount, submitted: this.submittedCount };
  }

  /**
   * The engine's `send`. A frame that comes while no carrier is live waits unnumbered until one is: a resume's request
   * and answer sign this end's count, the peer is granted exactly the frames that count names, and this frame goes after
   * that replay as live traffic, charged as any. A receipt that waited is dropped at the resume: the receipt or proof
   * this end sends first on the new carrier carries its whole count, so this one would reach the peer only as a stale
   * receipt, charged against its allowance.
   */
  readonly send = (bytes: Uint8Array): Promise<void> => {
    if (!this.carrier && this.keeping) return this.park().then(() => bytes[1] === FrameType.RECEIVED ? undefined : this.submit(bytes));
    return this.submit(bytes);
  };

  /** Numbers and keeps a frame, and writes it on the live carrier, or parks it numbered when that carrier was just lost. */
  private submit(bytes: Uint8Array): Promise<void> {
    if (counted(bytes)) {
      this.submittedCount += 1n;
      if (this.keeping) {
        this.prune();
        this.copies.push({ n: this.submittedCount, bytes: bytes.slice() });
        this.copyBytes += bytes.byteLength;
        // the engine bounds its flight; more than that here is a fault, and resume is turned off rather than a frame dropped
        if (this.copyBytes > MUX_FLIGHT.total || this.copies.length > RESUME_MAX_FRAMES) {
          this.stopKeeping();
          // the frames it no longer holds could not be sent again: the session is no longer resumable at all
          this.overflowed();
        }
      }
    }
    const carrier = this.carrier;
    if (!carrier) {
      if (!this.keeping) return Promise.reject(new Error("Relay carrier is down"));
      return this.park();
    }
    const written = carrier.send(bytes.slice().buffer);
    if (!this.keeping) return written;
    return written.catch(() => {
      // a newer carrier is live: its resume sent this frame again, or the peer had it, and nothing would release a wait
      if (this.carrier && this.carrier !== carrier) return;
      if (!this.keeping) throw new Error("Relay carrier send failed");
      if (this.carrier === carrier) this.lost();
      return this.park();
    });
  }

  /** A record decrypted on one of this session's carriers. */
  inbound(data: string | ArrayBuffer): void {
    if (typeof data !== "string" && data.byteLength >= 2 && new Uint8Array(data)[1] !== FrameType.RECEIVED) this.receivedCount += 1n;
  }

  /** The session is not resumable: copies are dropped and a lost carrier fails the engine. */
  stopKeeping(): void {
    this.keeping = false;
    this.copies.length = 0;
    this.copyBytes = 0;
    for (const waiting of this.parked.splice(0)) waiting.reject(new Error("Relay carrier is down"));
  }

  /** The carrier is gone: nothing more is written, the engine's clock stops, and its next send waits. */
  suspend(): void {
    this.carrier = undefined;
    this.clock.freeze();
  }

  /**
   * At a resume, before the peer's proof or receipt reaches the engine: the peer sends that record and then every frame
   * it kept above this end's count, at once. Their number is known from the authenticated counts, at most
   * RESUME_MAX_FRAMES, and the engine takes exactly that many on top of its balance; the peer's live traffic after them
   * meets the normal limit.
   */
  grantReplay(peerSubmitted: bigint): void {
    const replay = peerSubmitted > this.receivedCount ? peerSubmitted - this.receivedCount : 0n;
    this.engine?.grantReceive(1 + Number(replay > BigInt(RESUME_MAX_FRAMES) ? BigInt(RESUME_MAX_FRAMES) : replay));
  }

  /**
   * Before a record of the peer's reaches the engine: a RECEIVED frame that acknowledges frames this end sent and the
   * peer had not acknowledged yet is not charged against the peer's receive allowance (one token is granted for the one
   * the engine takes). There is at most one such frame per frame this end sent, so it cannot add to the allowance; a
   * duplicate, stale or impossible receipt and every other frame are charged as always. Returns whether it granted.
   */
  creditReceipt(bytes: Uint8Array): boolean {
    if (!this.engine || bytes[1] !== FrameType.RECEIVED) return false;
    let through: bigint;
    try {
      const frame = decodeFrame(bytes);
      if (frame.type !== FrameType.RECEIVED) return false;
      through = frame.payload;
    } catch { return false; }
    if (through <= this.engine.stats.acknowledged || through > this.submittedCount) return false;
    this.engine.grantReceive(1);
    return true;
  }

  /** The adapter's own RECEIVED frame, the first record its end sends on a resumed carrier: the receipt or the proof. */
  ownReceipt(): Uint8Array {
    return receiptFrame(this.receivedCount);
  }

  /**
   * The peer's authenticated count: flight up to it is released, as a receipt from the peer would, without spending
   * any of the peer's receive allowance (it is no frame of the peer's).
   */
  acknowledge(peerReceived: bigint): void {
    this.engine?.reconcile(peerReceived);
    this.prune();
  }



  /**
   * On a resume proven or confirmed: every kept frame numbered above `peerReceived` goes again on `carrier`, in order,
   * `carrier` becomes the live one, time runs again with the grace, and the parked send is released. False, with time
   * still stopped and nothing released, when the carrier was lost in the replay itself (a send its owner retired it
   * in, which held the session again): the suspension that loss started stands.
   */
  resume(carrier: ResumeCarrier, peerReceived: bigint): boolean {
    this.prune();
    this.carrier = carrier;
    for (const copy of this.copies) {
      if (copy.n <= peerReceived) continue;
      void carrier.send(copy.bytes.slice().buffer).catch(() => { if (this.carrier === carrier) this.lost(); });
      if (this.carrier !== carrier) return false;
    }
    // the peer could send nothing while the session was held: its receive allowance refilled for that time
    this.engine?.restAfterSuspension(this.clock.thaw(RESUME_TIMER_GRACE_MS));
    for (const waiting of this.parked.splice(0)) waiting.resolve();
    return true;
  }

  /** The session ended: the parked send fails, so the engine's pump returns. */
  end(): void {
    this.ended = true;
    this.carrier = undefined;
    this.stopKeeping();
  }

  private park(): Promise<void> {
    if (this.ended) return Promise.reject(new Error("Relay session ended"));
    return new Promise((resolve, reject) => { this.parked.push({ resolve, reject }); });
  }

  private prune(): void {
    const acknowledged = this.engine?.stats.acknowledged ?? 0n;
    while (this.copies[0] && this.copies[0].n <= acknowledged) {
      this.copyBytes -= this.copies.shift()!.bytes.byteLength;
    }
  }
}



/** A lane's socket, as the lane's own handlers see it. */
export interface LaneSocket {
  /** The socket's readyState now: a direct socket that reads OPEN was named by the app. */
  readonly readyState: number;
  /** The app named the socket (its plugin answered `open`), when the socket can say so: a failure then reads failed, whatever readyState says by then. */
  readonly named?: boolean | undefined;
  /** Closes the socket, and the keys installed on it. */
  close(): void;
}

/** What a lane does with an `e2ee_resumed` on its socket. */
export type LaneAnswer =
  /** install `keys` on this lane's socket and send the receipt: the carrier is provisional */
  | { readonly kind: "taken"; readonly keys: ResumeTrafficKeys; readonly peer: ResumeAnswer }
  /** the answer does not hold: this lane ends */
  | { readonly kind: "end" }
  /** not this lane's attempt any more, or handled at or after its deadline: nothing is taken */
  | { readonly kind: "ignored" };

/**
 * One socket of an attempt. A lane sends one request and takes at most one answer. An observer is a direct lane that
 * had not read its `assigned` when another lane's answer was taken: it writes nothing and reads one frame.
 */
export class ClientResumeLane {
  role: "lane" | "observer" | "ended" = "lane";
  /** The relay this lane's socket went through, once it has one; undefined for a direct lane. */
  relay: string | undefined;
  private socket: LaneSocket | undefined;
  private named = false;
  private assignedRead = false;
  /** A direct lane read its `assigned` while its attempt was current and before the deadline. */
  private openedInTime = false;
  private failedSocket = false;
  private requested: ResumeLane | undefined;
  private refusal: ResumeRefusalCode | undefined;
  /** The relay said it has nobody for the PC: the request waits there. */
  private absent = false;

  constructor(readonly attempt: ClientResumeAttempt, readonly route: "relay" | "direct") {}

  /** This lane only waits for a PC its relay does not have. */
  get waits(): boolean { return this.role === "lane" && this.absent; }

  /** The code of the refusal this lane read, if it read one. */
  get refusedWith(): ResumeRefusalCode | undefined { return this.refusal; }

  /** The socket this lane holds, or what stands for it until one is picked: closed at once when the lane already left its attempt. */
  bind(socket: LaneSocket): void {
    this.socket = socket;
    this.sample();
    if (this.role === "ended") socket.close();
  }

  /** Reads the socket's state: a direct socket that read OPEN once was named by the app. */
  private sample(): void {
    if (this.socket?.readyState === 1 || this.socket?.named === true) this.named = true;
  }

  /** Every handler asks this first: this lane, in this role, of the attempt that is current. */
  private owns(role: "lane" | "observer"): boolean {
    this.sample();
    return this.attempt.current && this.role === role;
  }

  /**
   * The socket's first frame, a valid `assigned`. A direct lane has opened by this and by nothing else, read before its
   * attempt's deadline. Returns the request to send, or null.
   */
  assigned(pcOnline: boolean | undefined): string | null {
    if (!this.owns("lane")) return null;
    // what it says of where the PC is counts whenever it came: the deadline decides only what is signed and sent
    this.attempt.heard(this.route, pcOnline);
    // one reading decides both: at or after the deadline nothing is signed or sent (the PC must not accept, and retire its
    // carrier, for nothing), and a direct lane has not opened in time
    if (!this.attempt.before()) {
      this.attempt.over();
      return null;
    }
    this.assignedRead = true;
    if (this.route === "relay" && pcOnline === true) this.attempt.pcOnline = true;
    this.absent = this.route === "relay" && pcOnline === false;
    if (this.absent && this.attempt.sessionUnknown) { this.leave(); return null; }
    if (this.route === "direct") this.openedInTime = true;
    if (this.attempt.phase !== "open") return null;
    this.requested = this.attempt.keys.lane(this.attempt.counts());
    return this.requested.request;
  }

  /**
   * An `e2ee_resumed` on this lane's socket, before any keys are installed on it (client steps 0 to 4). Whose answer it
   * is comes first, and only for a first answer of the current attempt is the clock read.
   */
  answer(text: string): LaneAnswer {
    if (!this.owns("lane") || this.attempt.taken || !this.requested) return { kind: "ignored" };
    if (!this.attempt.before()) {
      this.attempt.over();
      return { kind: "ignored" };
    }
    const result = this.requested.take(text, this.attempt.counts());
    if (result.kind === "refused") {
      this.leave();
      return { kind: "end" };
    }
    this.attempt.took(this, result.keys);
    return { kind: "taken", keys: result.keys, peer: result.answer };
  }

  /** An `e2ee_resume_refused` on this lane's socket: that lane ends, and nothing else. False when it was not this lane's to read. */
  refused(code: ResumeRefusalCode): boolean {
    if (!this.owns("lane") || this.attempt.taken?.lane === this) return false;
    this.refusal = code;
    // told before the lane leaves: on the attempt's last lane, leaving ends the attempt and its listeners with it
    this.attempt.pcAnswered = true;
    this.attempt.found();
    if (code === RESUME_UNKNOWN_SESSION_CODE) {
      this.attempt.sessionUnknown = true;
      for (const lane of this.attempt.lanes) if (lane.waits) lane.detach();
    }
    this.leave();
    return true;
  }

  /** The socket closed or failed, whoever closed it. */
  closed(): void {
    // a lane that already ended closed its socket itself: that close is no failure of the network
    if (this.role === "ended") return;
    this.sample();
    if (this.route === "direct" && !this.assignedRead && this.named) this.failedSocket = true;
    const owned = this.attempt.current && this.role === "lane";
    const provisional = owned && this.attempt.taken?.lane === this;
    // ownership goes first; a provisional carrier that went before the proof is a miss, and its keys are zeroed before
    // the socket is closed
    this.role = "ended";
    if (provisional) this.attempt.over();
    this.socket?.close();
    if (owned && !provisional) this.attempt.laneEnded();
  }

  /** A first frame that is no valid `assigned`: a direct lane failed. */
  invalid(): void {
    this.failedSocket = this.route === "direct";
    this.closed();
  }

  /** The first record that authenticated on this lane's provisional carrier (client step 7): true when it proves the resume. */
  firstRecord(): boolean {
    if (!this.owns("lane") || this.attempt.taken?.lane !== this || this.attempt.phase !== "provisional") return false;
    if (!this.attempt.before()) {
      this.attempt.over();
      return false;
    }
    this.attempt.proved();
    return true;
  }

  /** The one frame an observer reads: a valid `assigned` before the deadline is an open. Whatever it is, the observer goes. */
  observed(isAssigned: boolean): void {
    if (!this.owns("observer")) return;
    if (isAssigned) {
      this.assignedRead = true;
      if (this.attempt.before()) this.openedInTime = true;
    } else this.failedSocket = true;
    this.detach();
  }

  /** Leaves the attempt, then closes the socket: a callback that runs inside that close belongs to no attempt. */
  detach(): void {
    if (this.role === "ended") return;
    this.role = "ended";
    this.socket?.close();
  }

  /** Another lane's answer was taken: a direct lane that had not read its `assigned` stays as an observer. */
  yieldRole(): "observer" | "ended" {
    this.role = this.route === "direct" && !this.assignedRead ? "observer" : "ended";
    return this.role;
  }

  /** Closes the socket of a lane that already left its place. */
  closeSocket(): void {
    this.socket?.close();
  }

  report(proven: boolean): LaneReport {
    this.sample();
    const end: LaneEnd = this.attempt.taken?.lane === this ? { kind: proven ? "proven" : "answered" }
      : this.refusal !== undefined ? { kind: "refused", code: this.refusal } : { kind: "closed" };
    if (this.route === "relay") return { route: "relay", end };
    const direct: DirectLaneState = this.openedInTime ? "open" : this.failedSocket ? "failed" : this.named ? "dialled" : "asked";
    return { route: "direct", end, direct };
  }

  private leave(): void {
    this.role = "ended";
    this.socket?.close();
    this.attempt.laneEnded();
  }
}

/** The client's resumable session: its secret, its adapter and its current attempt. */
export class ClientResume {
  state: "live" | "suspended" | "ended" = "live";
  current: ClientResumeAttempt | undefined;
  /** The base clock's reading when the last proven carrier was lost; undefined while live. */
  lostAt: number | undefined;
  /** The base clock's reading when a carrier of this session last delivered a record. */
  lastRecordAt: number;

  constructor(readonly keys: ResumeClient, readonly adapter: ResumeAdapter, readonly clock: MuxClock, readonly windowMs: number) {
    this.lastRecordAt = clock.now();
  }

  /** The live carrier went: true when the session is kept for a resume, false when it ends as before. */
  lose(): boolean {
    if (this.state !== "live" || !this.adapter.resumable) return false;
    this.state = "suspended";
    this.lostAt = this.clock.now();
    this.adapter.suspend();
    return true;
  }

  /** The resume window is over at this reading of the base clock. */
  windowOver(now: number): boolean {
    return this.lostAt !== undefined && now >= this.lostAt + this.windowMs;
  }

  /**
   * A new attempt with the next generation. `start` is the base clock's reading at which the attempt rule was applied,
   * and the attempt's one deadline is `start + RESUME_ANSWER_MS`. Null unless suspended, or once out of generations.
   */
  attempt(start: number, kind: "every" | "direct" = "every"): ClientResumeAttempt | null {
    if (this.state !== "suspended" || (this.current !== undefined && this.current.phase !== "over")) return null;
    const keys = this.keys.attempt();
    if (!keys) return null;
    this.current = new ClientResumeAttempt(this, keys, kind, start + RESUME_ANSWER_MS);
    return this.current;
  }

  /** The proof of the current attempt was taken: the session is live on that attempt's carrier. */
  proven(): void {
    this.state = "live";
    this.lostAt = undefined;
  }

  end(): void {
    if (this.retire()) this.adapter.end();
  }

  /**
   * The session can no longer be resumed: ended first, then its secret and MAC keys zeroed, and only then is a pending
   * attempt over, whose lanes' closes and hooks run outside. A live carrier carries on until it is lost.
   */
  retire(): boolean {
    if (this.state === "ended") return false;
    this.state = "ended";
    this.keys.end();
    this.current?.over();
    return true;
  }
}

/**
 * One attempt: one generation, its lanes, and one deadline for the answer and the proof. An attempt with no answer yet
 * may move that deadline (`mayWait`); one with an answer never does. Settles `report` once it is over: proven, a miss, or
 * ended before it reached the PC.
 */
export class ClientResumeAttempt {
  phase: "open" | "provisional" | "over" = "open";
  readonly lanes: ClientResumeLane[] = [];
  pcOnline = false;
  /** What the relay's `assigned` said of the PC (relayHintOf). */
  relayHint: RelayHint | undefined;
  /** A direct lane read its `assigned`, which the PC itself sends, whatever the deadline then decided. */
  directAssigned = false;
  /** A lane of this attempt read the PC's response to its request: an answer taken, or a refusal. */
  pcAnswered = false;
  /** A lane read 4011: the PC is there, so a lane that only waits for it to come to a relay would hold up the hello. */
  sessionUnknown = false;
  taken: { readonly lane: ClientResumeLane; readonly keys: ResumeTrafficKeys } | undefined;
  readonly report: Promise<AttemptReport>;
  /**
   * Asked at the deadline while no answer was taken: true gives the attempt another RESUME_ANSWER_MS. Only its owner knows
   * that the PC is away and that nothing which must not take effect late waits for it (docs/relay.md, "Attempts and the wait").
   */
  mayWait: (() => boolean) | undefined;
  /** The attempt went past its first deadline, waiting for a PC that is away. */
  waited = false;
  private readonly settle: (report: AttemptReport) => void;
  private cancelTimer: CancelTimer;
  private success = false;
  private readonly overHooks: (() => void)[] = [];
  private readonly foundHooks: (() => void)[] = [];
  /** Lanes the caller scheduled and has not registered yet: the attempt is not over while one is held. */
  private reserved = 0;

  constructor(readonly session: ClientResume, readonly keys: ResumeAttempt, readonly kind: "every" | "direct", public deadline: number) {
    const settled = Promise.withResolvers<AttemptReport>();
    this.report = settled.promise;
    this.settle = settled.resolve;
    this.cancelTimer = this.arm();
  }

  /** The cleanup when nothing arrives: the deadline itself is read where an answer and a first record are handled. */
  private arm(): CancelTimer {
    const { clock } = this.session;
    return clock.setTimeout(() => {
      if (!this.current) return;
      if (this.phase !== "open" || this.mayWait?.() !== true) { this.over(); return; }
      this.waited = true;
      this.deadline = clock.now() + RESUME_ANSWER_MS;
      this.cancelTimer = this.arm();
    }, Math.max(0, this.deadline - clock.now()));
  }

  get gen(): number { return this.keys.gen; }

  /** The PC's proof was taken in time on the taken lane. */
  get proven(): boolean { return this.success; }

  /** The session's current attempt, not over. */
  get current(): boolean { return this.session.current === this && this.phase !== "over"; }

  /** One reading of the session's clock, before the deadline: time a sleep took counts there, so a proof after one releases nothing. */
  before(): boolean { return this.session.clock.now() < this.deadline; }

  counts(): { acknowledged: bigint; received: bigint; submitted: bigint } { return this.session.adapter.counts(); }

  /** A new lane, registered before its socket exists, or null once the attempt took an answer or is over. */
  lane(route: "relay" | "direct"): ClientResumeLane | null {
    if (!this.current || this.phase !== "open") return null;
    const lane = new ClientResumeLane(this, route);
    this.lanes.push(lane);
    return lane;
  }

  /**
   * Holds the attempt open for a lane that is scheduled and not registered yet (a relay lane behind a direct head start,
   * a direct candidate queued for a place): a lane that ends before it does not end the attempt. The release, once,
   * comes when that lane registered or will never run.
   */
  reserve(): () => void {
    this.reserved++;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.reserved--;
      this.laneEnded();
    };
  }

  /** Runs once the attempt is over, whatever ended it. */
  onOver(hook: () => void): void {
    if (this.phase === "over") hook();
    else this.overHooks.push(hook);
  }

  /** Runs each time a lane's `assigned` or the PC's response, an answer taken or a refusal, says where the PC is (`relayHint`, `directAssigned`, `pcAnswered`). */
  onFound(hook: () => void): void {
    if (this.phase !== "over") this.foundHooks.push(hook);
  }

  /** @internal */
  found(): void { for (const hook of [...this.foundHooks]) hook(); }

  /** @internal An `assigned` read on a lane of this attempt, in time or not. */
  heard(route: "relay" | "direct", pcOnline: boolean | undefined): void {
    if (route === "direct") this.directAssigned = true;
    else this.relayHint = relayHintOf(this.relayHint, pcOnline);
    this.found();
  }

  /** @internal An answer was taken on `lane`: every other lane leaves its place first, and only then are sockets closed. */
  took(lane: ClientResumeLane, keys: ResumeTrafficKeys): void {
    this.taken = { lane, keys };
    this.phase = "provisional";
    const closing = this.lanes.filter((other) => other !== lane && other.role === "lane" && other.yieldRole() === "ended");
    for (const other of closing) other.closeSocket();
    this.pcAnswered = true;
    this.found();
  }

  /** @internal The proof was handled in time. */
  proved(): void {
    this.success = true;
    this.session.proven();
    this.over();
  }

  /** @internal A lane ended: with no answer taken and no lane left, the attempt is over. */
  laneEnded(): void {
    if (this.phase === "open" && this.reserved === 0 && this.lanes.every((lane) => lane.role !== "lane")) this.over();
  }

  /**
   * Ends the attempt, in the order of every terminal path: over first, then the keys of a provisional carrier that proved
   * nothing wiped (the handle closes the channel that holds them, which clears its cipher states), and only then do its lanes leave and close and its hooks run.
   */
  over(): void {
    if (this.phase === "over") return;
    this.phase = "over";
    this.foundHooks.length = 0;
    this.cancelTimer();
    if (this.taken && !this.success) this.taken.keys.wipe();
    for (const lane of this.lanes) if (this.taken?.lane !== lane || !this.success) lane.detach();
    this.settle({ kind: this.kind, lanes: this.lanes.map((lane) => lane.report(this.success)), pcOnline: this.pcOnline, proven: this.success });
    for (const hook of this.overHooks.splice(0)) hook();
  }
}
