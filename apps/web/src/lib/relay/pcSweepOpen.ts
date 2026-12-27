import { OFFLINE_AFTER_MS } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { displayFinding, keepFinding, keptAbsence, onKeptPcFacts, sessionAnsweredSince } from "./keptPcFacts.ts";
import { PC_RECHECK_MS, probeInSight } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import { checkDirectPc, checkPc, sweepOf, targetRouteKey } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import { pcSweepOn, type PcSweepPorts } from "./pcSweep.ts";
import { budgetedProbe, CHECK_AT_ONCE, CHECK_PCS, inCheckSlot, recentStarts, sweepCursor } from "./pcSweepBudget.ts";
import { keyIdOf } from "../../../../../next/bridge/lib/relay/shellState.ts";
export { PC_RECHECK_MS as CHECK_GAP_MS } from "../../../../../next/bridge/lib/relay/pcHub.ts";

type Rest<Args extends readonly unknown[]> = Args extends readonly [unknown, ...infer Others] ? Others : never;

/** Read as each sweep is made, not once as this file loads. */
const ports = (): PcSweepPorts => ({
  budgetedProbe, CHECK_AT_ONCE, CHECK_PCS, checkDirectPc, checkPc, displayFinding, inCheckSlot, keepFinding, keptAbsence, keyIdOf,
  OFFLINE_AFTER_MS, onKeptPcFacts, PC_RECHECK_MS, probeInSight, recentStarts, sessionAnsweredSince, sweepCursor, sweepOf, targetRouteKey,
});

/** The sweep as a page runs it: with the browser's shared budget and kept findings, and the PC's own checks (pcSweep.ts pcSweepOn). */
export const createPcSweep = (...sweep: Rest<Parameters<typeof pcSweepOn>>): ReturnType<typeof pcSweepOn> => pcSweepOn(ports(), ...sweep);
