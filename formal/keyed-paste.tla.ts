/**
 * Formal TLA-ts model of the two waits around the Enter of a message that Codex on Windows takes as single keys
 * (`apps/host/core/keyed-paste.ts`, used by `dispatchPendingText` in `apps/host/core/pending-dispatch.ts`).
 *
 * Imports and drives the production `KeyedPaste` class. Its timer and its looks are promises that one action each settles,
 * so Codex takes a key, draws, swallows or takes the Enter, somebody types, and the send is cut off, between any two steps.
 * Codex is the other actor, by the rules of its code: it works through its keys one at a time, shows the text once they
 * have stopped, and takes an Enter for a line of the text until some time after the last one.
 *
 * Verifies:
 * - `noForbiddenEnter`: one Enter at most, only after a look had our whole text alone in the box, never once the send was
 *   cut off or somebody typed in Ovis before that look ended, and never while Codex would take it for a line of the text.
 * - `okOnlyWhenItWent`: the send is called sent only when the text is out of the box, also when one look met a redraw.
 * - `waitsEnd`: neither wait goes on past its limit.
 *
 * Bounds: 1 message of 3 keys, limits of 5 s and of 2 s with pauses that take 2.5 s and 0.7 s (a timer can only be late),
 * 1 cut-off, 1 letter typed at the PC, 1 look that fails and 1 that meets a redraw.
 *
 * Left out: how a screen becomes "ours", which `keyed-paste.test.ts` checks on recorded screens; the checks of the
 * conversation, of masked prompts and of cards between the first wait and the Enter, and the last look at the box right
 * before it, which stand in `dispatchPendingText`; a letter typed at the PC after that last look.
 *
 * Traceability: `apps/host/core/keyed-paste.ts`, `apps/host/core/pending-dispatch.ts` (`keyed`)
 */
import { type BoxLook, KeyedPaste, LEAVE_MS } from "../apps/host/core/keyed-paste.ts";

const KEYS = 3;
/** 5 s and 10 ms a key */
const SHOW_MS = 5_030;
/** `reaches`: waiting for the box to show the text. `rests`: the pause after it. `leaves`: waiting for the text to go. */
let step: "reaches" | "rests" | "leaves" | "sent" | "unsent" | "unconfirmed" = "reaches";
/** the keys Codex has worked through, and how many of them its box shows */
let keys = 0;
let drawn = 0;
/** an Enter would be a line of the text: its last key came less than 120 ms ago */
let inBurst = false;
let letter = false;
/** Codex took the Enter: the text is out of the box once that is drawn */
let taken = false;
let cleared = false;
let enters = 0;
/** the sender was cut off, or somebody typed in Ovis */
let calledOff = false;
let clock = 0;
let tornLooks = 0;
let failedLooks = 0;
let settleLook: ((look: BoxLook) => void) | null = null;
let settlePause: (() => void) | null = null;
let violation: string | null = null;
let overlong = false;

const box = (): BoxLook => cleared || drawn < KEYS ? "other" : letter ? "more" : "ours";
const paste = new KeyedPaste(
  () => new Promise<BoxLook>((resolve) => { settleLook = resolve; }),
  () => !calledOff,
  () => clock,
  (ms) => {
    if (clock + ms > (step === "leaves" ? LEAVE_MS : SHOW_MS)) overlong = true;
    return new Promise<void>((resolve) => { settlePause = resolve; });
  },
);

function end(as: "sent" | "unsent" | "unconfirmed"): void {
  step = as;
  clock = 0;
}

void paste.shown(KEYS).then((shown) => {
  if (!shown) {
    if (!calledOff && clock < SHOW_MS) violation = "gave up early";
    end("unsent");
    return;
  }
  if (calledOff) violation = "went on after it was called off";
  step = "rests";
  clock = 0;
});

export const takeKey = (): void => {
  if (keys === KEYS || enters > 0) return;
  keys += 1;
  inBurst = true;
};

/** Codex draws at any time; its real box waits for the keys to stop, which shows the text later and never earlier. */
export const draw = (): void => {
  if (step !== "reaches" && step !== "rests" && step !== "leaves") return;
  if (taken) cleared = true;
  else drawn = keys;
};

/** Somebody at the PC. Between the first wait and the Enter it is the last look of the dispatch that finds the letter. */
export const typeAtThePc = (): void => { if (step === "leaves" || (step === "reaches" && drawn === KEYS)) letter = true; };

export const callOff = (): void => { if (step === "reaches" || step === "rests") calledOff = true; };

/** `torn`: read in the middle of a redraw, so that the text seems gone. */
export const finishLook = (read: "whole" | "torn" | "failed"): void => {
  if (settleLook === null || (read === "torn" && tornLooks > 0) || (read === "failed" && failedLooks > 0)) return;
  const done = settleLook;
  settleLook = null;
  if (read === "torn") tornLooks += 1;
  if (read === "failed") failedLooks += 1;
  done(read === "torn" ? "other" : read === "failed" ? "unread" : box());
};

export const finishPause = (): void => {
  if (settlePause === null) return;
  const done = settlePause;
  settlePause = null;
  clock += step === "leaves" ? 660 : 2_500;
  done();
};

/** The pause of 120 ms after the wait is over, and the Enter goes. `lost`: Codex does nothing with it. */
export const press = (lost: boolean): void => {
  if (step !== "rests") return;
  if (calledOff) { end("unsent"); return; }
  // the pause began after the look that had the whole text, so after the last key
  if (keys === KEYS) inBurst = false;
  enters += 1;
  if (keys < KEYS || inBurst || enters > 1) violation = "pressed Enter into the text";
  taken = !lost && keys === KEYS && !inBurst;
  step = "leaves";
  void paste.left().then((after) => {
    if (after === "other") end("sent");
    else end(after === "unread" ? "unconfirmed" : "unsent");
  });
};

export const noForbiddenEnter = (): boolean => violation === null && enters <= 1;
export const okOnlyWhenItWent = (): boolean => step !== "sent" || (taken && cleared);
export const waitsEnd = (): boolean => !overlong;
