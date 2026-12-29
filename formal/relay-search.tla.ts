/**
 * Formal TLA-ts model of `searchRelays` (`packages/mux/relay-search.ts`): one open, or one resume attempt, that looks for a
 * PC on two relays while the relays go down and come up and the PC moves between them.
 *
 * Drives the production function. Its two lanes are stand-ins for `openRelayChannel` and `openResumeLane`: a relay says once
 * whether it has the PC, keeps the lane when it has not, and passes the PC's first frame on when the PC comes to it.
 *
 * Verifies:
 * - `onlyOneLaneGoesOn`: the PC is heard on one lane at most, so a one-use pairing code is sent once.
 * - `noRelayIsLeftOut`: while a lane waits for the PC on one relay, every relay has a lane, is asked again later, or turned
 *   this device away.
 * - `theSearchWaitsForSomething`: a search that is not over has a lane open.
 * - `nothingStaysBehind`: once it is over no lane but the one that opened is left, and no timer.
 * - `awayIsSaidOnlyWhenItIsSo`: the PC is called away only when each relay was asked and none is left to answer.
 * - `aPcThatStaysIsFound`: once the PC stays on a relay that stays up and did not turn this device away, the search ends.
 *
 * Bounds: 2 relays, each up or down and the PC anywhere at first, then 1 event (2 with `--full`): the PC moves, a relay goes
 * down or comes up, or a relay turns the device away.
 * Assumed: a lane, a timer and the PC's answer each get their turn (`TLA.fair`); how long each takes is left open, so a timer
 * may run at any time. Only the whole wait for the PC (`PC_ANSWER_MS`, 15 s) is known to be longer than `ASK_NEXT_MS`.
 * Left out: which error ends a lane how (`relayLaneEnd` in `relay-channel.ts`), a caller that may ask no other relay, and
 * the resume attempt itself (`relay-resume-attempt.tla.ts`).
 *
 * Traceability: `packages/mux/relay-search.ts`, `packages/mux/relay-channel.ts`
 */
import { FULL } from "./bounds.ts";
import { searchRelays, type RelayLane, type RelayLaneEnd } from "../packages/mux/relay-search.ts";
import { TLA } from "tla";

type Relay = "near" | "far";
interface Line {
  readonly lane: RelayLane;
  readonly open: (channel: string) => void;
  readonly end: (end: RelayLaneEnd) => void;
  heard: "nothing" | "absent" | "there" | "pc";
}

const RELAYS: readonly Relay[] = ["near", "far"];

/** both start anywhere */
let up: { near: boolean; far: boolean };
let pcAt: Relay | "nowhere";
/** what happened to the relays and the PC since: a move, a relay that went down or came up, a relay that turned the device away */
let events = 0;
const EVENTS = FULL ? 2 : 1;

const lines: Record<Relay, Line | null> = { near: null, far: null };
const turnedAway: Record<Relay, boolean> = { near: false, far: false };
const asked: Record<Relay, boolean> = { near: false, far: false };
let timers: (() => void)[] = [];
let outcome: "searching" | "opened" | "failed" = "searching";
let heardOn = 0;
let toldWrong = false;

const live = (relay: Relay): boolean => lines[relay] !== null && !lines[relay]!.lane.signal.aborted;
const isOver = (): boolean => outcome !== "searching";

void searchRelays<string>({
  relays: RELAYS,
  open: (name, lane) => {
    const relay = name as Relay;
    const opened = Promise.withResolvers<string>();
    asked[relay] = true;
    lines[relay] = { lane, open: opened.resolve, end: opened.reject, heard: "nothing" };
    return opened.promise;
  },
  endOf: (end) => end as RelayLaneEnd,
  mayAsk: () => true,
  onAway: () => {
    if (!RELAYS.every((relay) => asked[relay] && !(live(relay) && lines[relay]!.heard !== "absent"))) toldWrong = true;
  },
  drop: () => {},
  clock: {
    now: () => 0,
    setTimeout: (run) => {
      timers.push(run);
      return () => { timers = timers.filter((timer) => timer !== run); };
    },
  },
  random: () => 0.5,
}).then(() => { outcome = "opened"; }, () => { outcome = "failed"; });

/** The relay's `assigned`. */
export const relayAnswers = (relay: Relay): void => {
  const line = lines[relay];
  if (line === null || !live(relay) || !up[relay] || line.heard !== "nothing") return;
  line.heard = pcAt === relay ? "there" : "absent";
  if (line.heard === "absent") line.lane.absent();
};
TLA.fair(relayAnswers);

/** The PC's first frame, on a lane the relay kept or gave it at once. */
export const pcAnswers = (relay: Relay): void => {
  const line = lines[relay];
  if (line === null || !live(relay) || !up[relay] || pcAt !== relay || line.heard === "nothing" || line.heard === "pc") return;
  line.heard = "pc";
  heardOn += 1;
  line.lane.reached();
};
TLA.fair(pcAnswers);

/** The rest of the way in. */
export const opens = (relay: Relay): void => {
  const line = lines[relay];
  if (line === null || !live(relay) || line.heard !== "pc") return;
  line.open("channel");
};
TLA.fair(opens);

/** The lane of a relay that is down goes. */
export const drops = (relay: Relay): void => {
  const line = lines[relay];
  if (line === null || !live(relay) || up[relay]) return;
  lines[relay] = null;
  line.end("again");
};
TLA.fair(drops);

/** The relay has too many waiting for this PC. */
export const turnsAway = (relay: Relay): void => {
  const line = lines[relay];
  if (events === EVENTS || line === null || !live(relay) || !up[relay] || line.heard === "pc") return;
  events += 1;
  lines[relay] = null;
  turnedAway[relay] = true;
  line.end("done");
};

/** The whole wait for the PC passed on this lane: the other relay was asked long before. */
export const givesUp = (relay: Relay): void => {
  const line = lines[relay];
  if (!RELAYS.every((other) => asked[other]) || line === null || !live(relay) || line.heard === "nothing" || line.heard === "pc") return;
  lines[relay] = null;
  line.end("away");
};

export const timerRuns = (which: 0 | 1): void => {
  const run = timers[which];
  if (run === undefined) return;
  timers = timers.filter((timer) => timer !== run);
  run();
};
TLA.fair(timerRuns);

export const pcMoves = (to: Relay | "nowhere"): void => {
  if (isOver() || events === EVENTS || pcAt === to) return;
  events += 1;
  pcAt = to;
};

export const relayTurns = (relay: Relay): void => {
  if (isOver() || events === EVENTS) return;
  events += 1;
  up = { ...up, [relay]: !up[relay] };
};

export const onlyOneLaneGoesOn = (): boolean => heardOn <= 1;
export const noRelayIsLeftOut = (): boolean =>
  isOver() || !RELAYS.some((relay) => live(relay) && lines[relay]!.heard === "absent")
  || RELAYS.every((relay) => live(relay) || turnedAway[relay] || timers.length > 0);
export const theSearchWaitsForSomething = (): boolean => isOver() || RELAYS.some(live);
export const nothingStaysBehind = (): boolean =>
  !isOver() || timers.length === 0 && RELAYS.every((relay) => !live(relay) || outcome === "opened" && lines[relay]!.heard === "pc");
export const awayIsSaidOnlyWhenItIsSo = (): boolean => !toldWrong;
/** But on a relay that turned the device away, only the next search asks it again. */
export const aPcThatStaysIsFound = TLA.leadsTo(
  () => events === EVENTS && pcAt !== "nowhere" && up[pcAt] && !turnedAway[pcAt],
  () => isOver(),
);
