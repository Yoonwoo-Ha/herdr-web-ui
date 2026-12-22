/**
 * Finds the PC on its relays, for an open and for one resume attempt (docs/relay.md, "Regional relays"). The PC may come
 * up on any of them, and a relay says once whether it has the PC and nothing when the PC arrives later. So a relay that
 * has nobody for the PC keeps its lane, and the next relay is asked beside it: whichever the PC comes to, it is found
 * there. Kept free of crypto and sockets so formal/relay-search.tla.ts can drive it.
 */
import type { MuxClock } from "./relay-mux-engine.ts";

/** How long a relay on which the PC is not heard keeps the next one waiting: one that is gone may answer nothing at all. */
export const ASK_NEXT_MS = 2_000;
/**
 * The pause before a relay that could not be reached is asked again while another one waits for the PC: 1 s, 4 s, then
 * 16 s, each times 0.5 to 1.5, so the pages one relay's restart dropped do not come back in lockstep.
 */
export const ASK_AGAIN_MS = [1_000, 4_000, 16_000] as const;

/**
 * How a lane that did not reach the PC ended. `again`: its relay could not be reached, so it is asked again while another
 * lane waits. `done`: its relay gave its answer. `away`: a relay was given the whole wait for the PC and it never came.
 * `final`: no other relay can change this.
 */
export type RelayLaneEnd = "again" | "done" | "away" | "final";

/** What the lane on one relay is given: the end of it, and whom to tell what it hears. */
export interface RelayLane {
  /** Aborted when the PC was heard on another relay, or the search is over. */
  readonly signal: AbortSignal;
  /** The relay has nobody for the PC. The lane goes on waiting for it there. */
  absent(): void;
  /** The PC was heard on this lane, before anything that counts was sent to it (a one-use code): every other lane ends. */
  reached(): void;
}

export interface RelaySearch<T> {
  /** In the order they are asked. */
  readonly relays: readonly string[];
  readonly open: (relay: string, lane: RelayLane) => Promise<T>;
  readonly endOf: (error: unknown) => RelayLaneEnd;
  /** Asked before a relay is asked beside another, or again. */
  readonly mayAsk: () => boolean;
  /** Told once when every relay was asked, none is left to answer and one of them waits for the PC. */
  readonly onAway: () => void;
  /** Lets go of what a lane still opened after the search was over. */
  readonly drop: (opened: T) => void;
  readonly clock: MuxClock;
  readonly random?: () => number;
}

interface Asked {
  readonly relay: string;
  /** `asking` and `waiting` (the relay has nobody for the PC) have a lane open, `pause` (asked again later) and `done` have none. */
  state: "asking" | "waiting" | "pause" | "done";
  tries: number;
  lane: AbortController | undefined;
  cancelTimer: (() => void) | undefined;
}

/** Resolves with the first lane that opens and its relay; rejects once no relay is left that could still bring the PC. */
export function searchRelays<T>(search: RelaySearch<T>): Promise<{ readonly opened: T; readonly relay: string }> {
  const { promise, resolve, reject } = Promise.withResolvers<{ readonly opened: T; readonly relay: string }>();
  const asked: Asked[] = [];
  let over = false;
  let chosen: Asked | undefined;
  let toldAway = false;

  const stop = (at: Asked): void => {
    at.cancelTimer?.();
    at.cancelTimer = undefined;
    const lane = at.lane;
    at.lane = undefined;
    at.state = "done";
    lane?.abort();
  };
  /** Ends every lane but `kept`. */
  const finish = (kept?: Asked): void => {
    over = true;
    for (const at of asked) if (at !== kept) stop(at);
    kept?.cancelTimer?.();
  };
  const fail = (error: unknown): void => { finish(); reject(error); };
  const everyoneAsked = (): boolean => asked.length === search.relays.length || !search.mayAsk();
  const tellAway = (): void => {
    if (over || toldAway || chosen !== undefined || !everyoneAsked()) return;
    if (asked.some((at) => at.state === "asking") || !asked.some((at) => at.state === "waiting")) return;
    toldAway = true;
    search.onAway();
  };
  /** True when another relay is asked now. */
  const askNext = (): boolean => {
    if (over || chosen !== undefined || everyoneAsked()) return false;
    begin();
    return true;
  };
  const begin = (): void => {
    const at: Asked = { relay: search.relays[asked.length]!, state: "asking", tries: 0, lane: undefined, cancelTimer: undefined };
    asked.push(at);
    ask(at);
  };
  const ask = (at: Asked): void => {
    const lane = new AbortController();
    at.lane = lane;
    at.state = "asking";
    // an event of a lane that ended, or of another than the one the PC was heard on, changes nothing
    const current = (): boolean => !over && at.lane === lane;
    if (!everyoneAsked()) at.cancelTimer = search.clock.setTimeout(() => { at.cancelTimer = undefined; askNext(); }, ASK_NEXT_MS);
    search.open(at.relay, {
      signal: lane.signal,
      absent: () => {
        if (!current() || chosen !== undefined) return;
        at.state = "waiting";
        at.cancelTimer?.();
        at.cancelTimer = undefined;
        askNext();
        tellAway();
      },
      reached: () => {
        if (!current() || chosen !== undefined) return;
        chosen = at;
        at.cancelTimer?.();
        at.cancelTimer = undefined;
        for (const other of asked) if (other !== at) stop(other);
      },
    }).then((opened) => {
      if (!current()) { search.drop(opened); return; }
      finish(at);
      resolve({ opened, relay: at.relay });
    }, (error: unknown) => { if (current()) ended(at, error); });
  };
  const ended = (at: Asked, error: unknown): void => {
    const end = search.endOf(error);
    // what the lane that has the PC comes to is the outcome: another relay is not asked for what the PC itself answered
    if (at === chosen || end === "final") { fail(error); return; }
    stop(at);
    const next = askNext();
    if (end === "away" && !next || !asked.some((other) => other.lane !== undefined)) { fail(error); return; }
    if (end === "again") {
      at.state = "pause";
      const pause = ASK_AGAIN_MS[Math.min(at.tries, ASK_AGAIN_MS.length - 1)]!;
      at.tries = Math.min(at.tries + 1, ASK_AGAIN_MS.length);
      at.cancelTimer = search.clock.setTimeout(() => {
        at.cancelTimer = undefined;
        if (search.mayAsk()) ask(at); else at.state = "done";
      }, pause * (0.5 + (search.random ?? Math.random)()));
    }
    tellAway();
  };

  // the first relay is asked whatever mayAsk says of the others
  begin();
  return promise;
}
