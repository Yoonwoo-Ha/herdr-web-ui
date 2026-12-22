/**
 * Formal TLA-ts model of `PrimaryRelay` (`apps/host/relay/primary-relay.ts`): which of a PC's two relay links is the primary
 * one, while its regional and its global relay, and the PC's own network, go away and come back.
 *
 * Drives the production class. The two links are stand-ins for `RelayLink`: each says `online` once it reached its relay,
 * an error once it lost it, and an error again for each try that fails.
 *
 * Verifies:
 * - `onlyForAGlobalRelayThatIsThere`: the global relay becomes the primary one only while its link is online.
 * - `notForThePcsOwnNetwork`: only failures in a row with the global link online count against the regional relay.
 * - `backOnlyAfterAWhile`: with the global link online, the regional one is primary again only once its whole time without a
 *   break has passed.
 * - `noTimerIsLeftOver`: a return is due only while the global relay is primary and the regional link is online.
 * - `aRegionalRelayThatStaysAwayIsLeft` and `aRegionalRelayThatStaysIsTakenBack`: once nothing changes any more, the primary
 *   one is the global relay while the regional one is away, and the regional one while that is there.
 *
 * Bounds: a relay or the network goes or comes back 3 times (4 with `--full`).
 * Assumed: each link goes on trying and the timer runs (`@fair`); how long each takes is left open, but the time a return waits is
 * counted from the last time the regional link came online.
 * Left out: the sessions (`apps/host/relay/keep-regional.contract.test.ts` runs them over real relays), a relay that refuses
 * the PC, and the choice of the regional relay.
 *
 * Traceability: `apps/host/relay/primary-relay.ts`, `apps/host/relay/service.ts`, `apps/host/relay/link.ts`
 */
import { FULL } from "./bounds.ts";
import { PrimaryRelay, REGIONAL_FAILOVER_ATTEMPTS } from "../apps/host/relay/primary-relay.ts";

type Relay = "regional" | "global";

const CHANGES = FULL ? 4 : 3;
let changes = 0;
const up: Record<Relay, boolean> = { regional: true, global: true };
let network = true;
const online: Record<Relay, boolean> = { regional: false, global: false };
/** failures of the regional link in a row with the global one online all along, as this model counts them, up to the number that matters */
let countedHere = 0;
let timer: (() => void) | null = null;
/** the timer that runs was set after the regional link last came online */
let whole = false;
let leftWrongly = false;
let blamedTheNetwork = false;
let cameBackEarly = false;
let timerRuns = false;

const primary = new PrimaryRelay({
  setTimeout: (run) => {
    timer = run;
    whole = true;
    return () => { timer = null; };
  },
}, () => {
  if (primary.relay === "global") {
    if (!online.global) leftWrongly = true;
    if (countedHere < REGIONAL_FAILOVER_ATTEMPTS) blamedTheNetwork = true;
  } else if (online.global && !(timerRuns && whole)) cameBackEarly = true;
});

const reaches = (relay: Relay): boolean => network && up[relay];

function says(relay: Relay, isOnline: boolean): void {
  online[relay] = isOnline;
  if (relay === "global") {
    if (!isOnline) countedHere = 0;
    primary.globalIs(isOnline ? "online" : "error");
    return;
  }
  if (isOnline) countedHere = 0;
  else {
    whole = false;
    countedHere = online.global ? Math.min(countedHere + 1, REGIONAL_FAILOVER_ATTEMPTS) : 0;
  }
  primary.regionalIs(isOnline ? "online" : "error", !isOnline);
}

/** @fair */
export const linkComesUp = (relay: Relay): void => {
  if (reaches(relay) && !online[relay]) says(relay, true);
};

/** @fair */
export const linkIsLost = (relay: Relay): void => {
  if (!reaches(relay) && online[relay]) says(relay, false);
};

/** @fair */
export const regionalTryFails = (): void => {
  if (!reaches("regional") && !online.regional && primary.relay === "regional") says("regional", false);
};

/** @fair */
export const returnIsDue = (): void => {
  const run = timer;
  if (run === null) return;
  timer = null;
  timerRuns = true;
  run();
  timerRuns = false;
};

export const relayTurns = (relay: Relay): void => {
  if (changes === CHANGES) return;
  changes += 1;
  up[relay] = !up[relay];
};

export const networkTurns = (): void => {
  if (changes === CHANGES) return;
  changes += 1;
  network = !network;
};

export const onlyForAGlobalRelayThatIsThere = (): boolean => !leftWrongly;
export const notForThePcsOwnNetwork = (): boolean => !blamedTheNetwork;
export const backOnlyAfterAWhile = (): boolean => !cameBackEarly;
export const noTimerIsLeftOver = (): boolean => timer === null || primary.relay === "global" && online.regional;

const _isGlobal = (): boolean => primary.relay === "global";
const _isRegional = (): boolean => primary.relay === "regional";
void _isGlobal;
void _isRegional;
/** @leadsTo _isGlobal */
export const aRegionalRelayThatStaysAwayIsLeft = (): boolean => changes === CHANGES && !reaches("regional") && reaches("global");
/** @leadsTo _isRegional */
export const aRegionalRelayThatStaysIsTakenBack = (): boolean => changes === CHANGES && reaches("regional");
