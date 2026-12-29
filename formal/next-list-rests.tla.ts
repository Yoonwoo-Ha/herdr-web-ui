/**
 * Formal TLA-ts model of `restingAt` and `restingOnceGone` (`apps/web/client/resting.ts`): the list of a phone, which lies ready behind the open pane.
 *
 * Imports and drives both production functions as `Side` (`apps/web/client/sheet.tsx`) does. PCs tell news at any moment, the
 * list is opened and closed by its address or pulled by a finger, its way out ends or is cut short, that end may be told
 * late, and a key or a question may use the list while it is away.
 *
 * Verifies:
 * - `whatIsInSightIsNow`: open, under a finger or on its way out, the list has the newest news.
 * - `whoeverUsesItHasItAsItIsNow`: so it does for a key or a question that goes by it while it is away.
 * - `awayItIsNotDrawn`: news alone changes nothing of a list that is away and that nobody uses.
 *
 * Bounds: 3 news, 3 openings. Left out: React's own drawing, which is taken to run once after each change, what the list
 * keeps in states of its own, and an old end that is told during the next way out, which Base UI takes back as it opens.
 *
 * Traceability: `apps/web/client/resting.ts`, `apps/web/client/sheet.tsx` (`Side`), `apps/web/client/list-live.ts`
 */
import { restingAt, restingOnceGone } from "../apps/web/client/resting.ts";

let told = 0;
let open = false;
let held = false;
let used = false;
/** it was closed, and its way out has not ended */
let leaves = false;
/** the end of a way out that was cut short may still be told */
let lateEnd = false;
let openings = 0;
let rests = { away: true, shown: 0 };
/** news alone changed a list that nobody saw or used */
let drawnForNobody = false;

const draws = (): void => { rests = restingAt(rests, { comes: open || held, uses: used, now: told }); };

export const aPcTells = (): void => {
  if (told >= 3) return;
  told += 1;
  const { shown } = rests, forNobody = !open && !held && !leaves && !used;
  draws();
  if (forNobody && rests.shown !== shown) drawnForNobody = true;
};

const comes = (): void => {
  openings += 1;
  if (leaves) lateEnd = true;
  leaves = false;
};
export const opens = (): void => {
  if (open || openings >= 3) return;
  comes();
  open = true;
  held = false;
  draws();
};
export const closes = (): void => {
  if (!open) return;
  open = false;
  leaves = true;
  draws();
};
export const aFingerPullsIt = (): void => {
  if (open || held || openings >= 3) return;
  comes();
  held = true;
  draws();
};
export const theFingerLetsItGoBack = (): void => {
  if (!held) return;
  held = false;
  leaves = true;
  draws();
};

const ends = (): void => { rests = restingOnceGone(rests, open || held); };
export const itsWayOutEnds = (): void => {
  if (!leaves) return;
  leaves = false;
  ends();
};
/** Told after it began to come again. */
export const anEndIsToldLate = (): void => {
  if (!lateEnd || !(open || held)) return;
  lateEnd = false;
  ends();
};

export const somebodyUsesIt = (): void => {
  if (used) return;
  used = true;
  draws();
};
export const nobodyUsesItAnyMore = (): void => {
  if (!used) return;
  used = false;
  draws();
};

export const whatIsInSightIsNow = (): boolean => !(open || held || leaves) || rests.shown === told;
export const whoeverUsesItHasItAsItIsNow = (): boolean => !used || rests.shown === told;
export const awayItIsNotDrawn = (): boolean => !drawnForNobody;
