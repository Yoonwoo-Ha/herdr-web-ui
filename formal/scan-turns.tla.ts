/**
 * Formal TLA-ts model of `createTurns` (`apps/host/panes/scan-turns.ts`): the turns by which the first reads of several
 * long transcripts go on, one window each.
 *
 * Imports and drives the production object directly. The scans are the model's: each asks for a turn, reads its window
 * and ends the turn, as often as it has windows; one may be given up while it waits, and then ends the turn it gets at once.
 *
 * Verifies:
 * - `oneWindowAtATime`: no two scans hold a turn at once.
 * - `inTheOrderAsked`: a turn goes to the scan that has waited longest, so a short transcript is never behind all of a long one.
 * - `everyScanGetsItsTurn` (liveness): a scan that waits gets a turn. The only fairness is that a turn held is ended.
 *
 * Bounds: 3 scans, 5 turns in all (7 with `--full`).
 * Left out: what a scan reads, and `createKeyedTurns`; transcript-scan-ahead.test.ts changes the file at every step of the real one.
 *
 * Traceability: `apps/host/panes/scan-turns.ts`
 */
import { createTurns } from "../apps/host/panes/scan-turns.ts";
import { FULL } from "./bounds.ts";
import { TLA } from "tla";

const TURNS = FULL ? 7 : 5;

const turns = createTurns();
const waiting: number[] = [];
const held: { scan: number; end: () => void }[] = [];
const givenUp: number[] = [];
let asked = 0;
let violation: string | null = null;

/** A scan is at the start of a window. */
export const ask = (scan: 0 | 1 | 2): void => {
  if (asked >= TURNS || waiting.includes(scan) || held.some((turn) => turn.scan === scan)) return;
  asked += 1;
  waiting.push(scan);
  void turns.take().then((end) => {
    const next = waiting.shift();
    if (next !== scan) violation ??= `scan ${String(scan)} got the turn of scan ${String(next)}`;
    const left = givenUp.indexOf(scan);
    if (left !== -1) { givenUp.splice(left, 1); end(); return; }
    held.push({ scan, end });
  });
};

/** The page that asked for a scan is gone while the scan waits. */
export const giveUp = (scan: 0 | 1 | 2): void => {
  if (waiting.includes(scan) && !givenUp.includes(scan)) givenUp.push(scan);
};

/** The window is read. */
export const finish = (): void => { held.shift()?.end(); };
TLA.fair(finish);

export const oneWindowAtATime = (): boolean => held.length <= 1;
export const inTheOrderAsked = (): boolean => violation === null;

export const everyScanGetsItsTurn = TLA.leadsTo(
  () => waiting.length > 0,
  () => waiting.length === 0,
);
