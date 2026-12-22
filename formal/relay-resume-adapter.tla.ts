/**
 * Formal TLA-ts model of `ResumeAdapter` (`packages/mux/relay-resume.ts`), one end of a resumable relay session.
 *
 * Drives the production class, wired as `apps/host/relay/session.ts` and `relay-channel.ts` wire it. The engine is
 * reduced to its pump, which waits for each send before it takes the next frame, and to the count the peer acknowledged.
 * A carrier is a FIFO that its loss empties. Its writes settle on their own, fulfilled or rejected, in any order and also
 * once a later carrier has the session: `ResumeCarrier` promises no more, though every socket of the app settles at once.
 *
 * Verifies:
 * - `peerReadsEachFrameOnce`: on a live carrier, what the peer read and what is on its way are the numbered frames, each
 *   once and in order.
 * - `pumpWaitsForAWrite`: the pump of a live or ended session waits for nothing but a write that is still open.
 * - `heldFramesHaveNoNumber`: a frame chosen while no carrier is live is not numbered, so the counts a resume signs stand.
 * - `waitingReceiptIsDropped`: a receipt that waited for a carrier is not written on it, behind the resume's own.
 * - `oldWritesEndNothing`: a failed write of an earlier carrier is no loss of the live one.
 * - `clockStopsWhileHeld`: the session's clock stands exactly while no carrier is live.
 *
 * Bounds: 2 sends, at most one of them a receipt, 3 carriers, 1 resume that fails under way.
 * Left out: the engine's own rules (`.claude/skills/verify-relay-mux` runs two real engines through one cut), the receive
 * allowance (`grantReplay`, `creditReceipt`), the bound past which copies stop, timers, and the resume's messages.
 *
 * Traceability: `packages/mux/relay-resume.ts`, `apps/host/relay/session.ts`, `packages/mux/relay-channel.ts`
 */
import type { MuxEngine } from "../packages/mux/relay-mux-engine.ts";
import { ResumeAdapter, type ResumeCarrier } from "../packages/mux/relay-resume.ts";

const SENDS = 2;
const CARRIERS = 3;
/** The frame types the adapter tells apart (`relay-mux.ts`): PING stands for every counted one. */
const PING = 7;
const RECEIVED = 9;

// the network and the peer
let carrierNow = 1;
/** the counted frames on their way on the live carrier, and the last one the peer read */
let wire: number[] = [];
let read = 0;
/** the writes that did not settle yet; `pump` marks the one the engine waits for */
let writes: { readonly carrier: number; readonly pump: boolean; readonly settled: PromiseWithResolvers<void> }[] = [];

// this end's owner: a session (`session.ts`) or a channel (`relay-channel.ts`)
let live = true;
let ended = false;
/** the live carrier was closed by this end, which has not heard that close yet: a resumed carrier of the PC */
let closing = false;
let resumeFailed = false;
let replaying = false;
/** the next write finds its carrier gone, and the owner holds the session again inside that write */
let failNext = false;

// the engine
const stats = { acknowledged: 0n };
let pumped = 0;
let receipts = 0;
let sending = false;
let choseWhileHeld = false;

let numberedWhileHeld = false;
let staleReceipt = false;
let oldFailureHeard = false;
/** the carrier whose failed write settles now */
let failing = 0;

const adapter = new ResumeAdapter({ now: () => 0, setTimeout: () => () => {} }, true, () => {
  if (failing !== 0 && failing !== carrierNow) oldFailureHeard = true;
  // a channel and a session's first carrier hold at once; the PC hears of a resumed carrier's end at its close
  if (carrierNow === 1) hold();
  else {
    closing = true;
    wire = [];
  }
});

function hold(): void {
  live = false;
  closing = false;
  wire = [];
  adapter.suspend();
}

function carrier(own: number): ResumeCarrier {
  return {
    send: (data) => {
      const bytes = new Uint8Array(data);
      if (bytes[1] === RECEIVED && choseWhileHeld) staleReceipt = true;
      if (closing) return Promise.reject(new Error("closed"));
      if (failNext) {
        failNext = false;
        hold();
        return Promise.reject(new Error("dropped"));
      }
      if (bytes[1] === PING) wire.push(bytes[2]!);
      // one open write stands for a whole replay: each of its frames has the same failure to report
      if (replaying && writes.some((write) => write.carrier === own)) return Promise.resolve();
      const settled = Promise.withResolvers<void>();
      writes.push({ carrier: own, pump: !replaying, settled });
      return settled.promise;
    },
  };
}

adapter.bind({
  stats, receiveBurst: 8_192, restAfterSuspension: () => {},
  reconcile: (through: bigint) => { stats.acknowledged = through; },
} as unknown as MuxEngine, carrier(1));

/** The pump takes the next frame, or the receipt it owes, once its last send returned. */
export const pump = (type: typeof PING | typeof RECEIVED): void => {
  if (sending || ended || pumped + receipts >= SENDS || type === RECEIVED && receipts > 0) return;
  if (type === PING) pumped += 1;
  else receipts += 1;
  sending = true;
  choseWhileHeld = !live;
  const numbered = adapter.submitted;
  const returned = (): void => { sending = choseWhileHeld = false; };
  void adapter.send(Uint8Array.of(1, type, pumped)).then(returned, returned);
  if (!live && adapter.submitted !== numbered) numberedWhileHeld = true;
};

/** An open write settles: a replayed frame's success changes nothing, so only its failure is a step. */
export const settle = (at: 0 | 1 | 2, ok: boolean): void => {
  const write = writes[at];
  if (!write || ok && !write.pump) return;
  writes.splice(at, 1);
  if (ok) { write.settled.resolve(); return; }
  failing = write.carrier;
  write.settled.reject(new Error("failed"));
  queueMicrotask(() => { failing = 0; });
};

/** The peer reads the next frame, and its receipt for all it read may arrive too. */
export const deliver = (receipt: boolean): void => {
  const next = wire.shift();
  if (next === undefined) return;
  read = next;
  if (receipt) stats.acknowledged = BigInt(read);
};

/** The live carrier went, by itself or because this end closed it. */
export const lose = (): void => {
  if (live && !ended) hold();
};

/**
 * A resume on the next carrier, from its signed counts to its proof (`adopt`, `confirm`): neither end's count can move in
 * between. The carrier may be lost in the replay, or in the same turn after it.
 */
export const resume = (lost: "no" | "in the replay" | "after it"): void => {
  if (live || ended || carrierNow >= CARRIERS || lost !== "no" && resumeFailed) return;
  if (lost !== "no") resumeFailed = true;
  carrierNow += 1;
  live = true;
  replaying = true;
  failNext = lost === "in the replay";
  adapter.acknowledge(BigInt(read));
  adapter.resume(carrier(carrierNow), BigInt(read));
  replaying = false;
  failNext = false;
  if (lost === "after it") hold();
};

export const end = (): void => {
  // with an idle pump nothing waits, and nothing is left to go wrong
  if (ended || !sending) return;
  ended = true;
  live = false;
  wire = [];
  adapter.end();
};

export const peerReadsEachFrameOnce = (): boolean =>
  !live || closing || read + wire.length === Number(adapter.submitted) && wire.every((n, at) => n === read + at + 1);
export const pumpWaitsForAWrite = (): boolean => !sending || !live && !ended || closing || writes.some((write) => write.pump);
export const heldFramesHaveNoNumber = (): boolean => !numberedWhileHeld;
export const waitingReceiptIsDropped = (): boolean => !staleReceipt;
export const oldWritesEndNothing = (): boolean => !oldFailureHeard;
export const clockStopsWhileHeld = (): boolean => ended || adapter.clock.frozen === !live;
