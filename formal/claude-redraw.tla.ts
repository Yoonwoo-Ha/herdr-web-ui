/**
 * Formal TLA-ts model of a Chat send's wait while Claude Code redraws its input box
 * (`apps/host/core/claude-redraw.ts`, used by `submitText` in `apps/host/core/composer.ts` and by `dispatchPendingText` in
 * `apps/host/core/pending-dispatch.ts`).
 *
 * Imports and drives the production `ClaudeRedraw` class, `claudeLookSays`, which decides each look, and `claudeCheckSays`,
 * which decides the check around it. The screen counts only when it is read, so each read of a look shows anything at all:
 * Claude draws, a dialog opens or closes, a person types or puts another paste in the place of ours, between two looks or
 * between two reads of one. Every look, the read of Claude's record after one that passed, and every pause is a promise
 * that one action settles, so the sender can be cut off, and somebody can type in Ovis, between any two steps of the wait.
 *
 * Verifies:
 * - `noForbiddenWrite`, judged at every write: a paste only over a box with nothing typed, or where the first look finds
 *   no box; Enter only with the message in the last read, never over an empty or a missing box, and on a folded paste only
 *   if no other words were seen since the paste; neither once the sender was cut off or somebody typed in Ovis during the
 *   wait, nor once any read met what stops this write, though it has gone since, or Claude's record named another
 *   conversation, or was written again and not read; one paste and one Enter at most; and no refusal without a reason,
 *   which a record written again is not.
 * - `oneSecondInAll`: the paste, its second check (herdr-core asks again) and the Enter wait REDRAW_WAIT_MS together.
 *
 * Bounds: 1 send, its paste checked twice and its Enter once, three reads a look with two pictures among them, pauses that
 * take 600 ms (a timer can only be late), so that the second one ends past the second.
 *
 * Left out: how a read of the screen becomes a `ClaudeBox` and whether the box is whole, on the screen or with the stored
 * rows above a low pane, which `claude-redraw-send.test.ts` drives through the real send; Send anyway's own box; how
 * `claudeWriteTarget` reads the record and tells that it was written again and that Claude runs in front, which
 * `claude-selection.test.ts` drives; that it looks at the screen once more after that read; and the moment between its
 * last step and the bytes, where the write's synchronous guard stands. A queued message waits in the same steps; a turn
 * that Claude begins by itself, which ends its wait for the paste, is one more way to be cut off. The colours belong to a
 * look's middle read, and hold for another only when it shows the same box: a tip that a person typed out is not known for
 * theirs without them. Typing in Herdr's own terminal reaches the send only as words on the screen.
 *
 * Traceability: `apps/host/core/claude-redraw.ts`, `apps/host/core/claude-live-box.ts` (`claudeInputLook`), `apps/host/core/composer.ts` (`drawn`),
 *   `apps/host/agents/claude/claude-selection.ts` (`claudeWriteTarget`)
 */
import { type ClaudeBox, claudeCheckSays, type ClaudeInputLook, claudeLookSays, ClaudeRedraw, REDRAW_WAIT_MS } from "../apps/host/core/claude-redraw.ts";

/**
 * `torn`: read in the middle of a redraw. `taken`: Claude's own tip, typed by a person now. `another`: somebody else's
 * folded paste, of as many lines as ours. `dialog`: whatever waits for a person in the box's place. `foreign`: a person's
 * `! command`. `missing`: no box.
 */
type Box = "tip" | "torn" | "ours" | "words" | "taken" | "another" | "dialog" | "foreign" | "empty" | "missing";
const TIP = "❯ Try this";
const WORDS: Readonly<Partial<Record<Box, string>>> = {
  ours: "❯ [Pasted text #1 +2 lines]", another: "❯ [Pasted text #2 +2 lines]", words: "❯ my own words", foreign: "! make", empty: "❯", dialog: "", missing: "",
};
const wordsOf = (seen: Box): string => WORDS[seen] ?? TIP;
const boxOf = (seen: Box): ClaudeBox => seen === "dialog" ? "waits" : seen === "missing" ? "none" : seen === "foreign" || seen === "empty" ? seen
  : seen === "ours" || seen === "another" ? "folded" : "words";

let clock = 0;
/** the sender was cut off, or somebody typed in Ovis: the send may not go on waiting */
let calledOff = false;
let step: "paste" | "paste again" | "Enter" | "sent" | "refused" = "paste";
let pastes = 0;
let enters = 0;
/** what the send's last look saw and said, and the words its looks saw in the box since the paste */
let sawLast: Box = "tip";
let saidLast: ClaudeInputLook = "redrawing";
let wordsSeen: Box | null = null;
let wordsChanged = false;
let sawStop = false;
/** the conversation in Claude's record as a check begins, and whether Claude wrote the record again before it ended */
let names: "ours" | "another" = "ours";
let rewritten = false;
let settleLook: ((look: ClaudeInputLook) => void) | null = null;
let settleRecord: (() => void) | null = null;
let settlePause: (() => void) | null = null;
let violation: string | null = null;
let overlong = false;

const newSend = (): ClaudeRedraw => new ClaudeRedraw(() => clock, (ms) => {
  // the clock moves only while the send waits, so it reads what the send has waited so far
  if (clock + ms > REDRAW_WAIT_MS) overlong = true;
  sawLast = "tip";
  return new Promise<void>((resolve) => { settlePause = resolve; });
});
let redraw = newSend();
const still = (): boolean => !calledOff;
/** One whole check: the record, the look at the screen, and whether the record is still the one it read. */
const check = async (): Promise<ClaudeInputLook> => {
  rewritten = false;
  if (names === "another") {
    sawStop = true;
    saidLast = "refused";
    return claudeCheckSays(false, "refused", false);
  }
  const says = await new Promise<ClaudeInputLook>((resolve) => { settleLook = resolve; });
  if (says === "ready") await new Promise<void>((resolve) => { settleRecord = resolve; });
  saidLast = rewritten ? "redrawing" : says;
  return claudeCheckSays(says === "ready" && !rewritten, says, rewritten);
};

function write(on: "tip" | "ours"): void {
  const may: readonly Box[] = on === "ours" ? ["ours", "another"] : redraw.waited ? ["tip", "empty"] : ["tip", "empty", "missing"];
  if (!may.includes(sawLast)) violation = `wrote over ${sawLast}`;
  if (on === "ours" && wordsChanged) violation = "pressed Enter on a paste that took the place of other words";
  if (redraw.waited && !still()) violation = "wrote after the wait was called off";
  if (sawStop) violation = "waited for what stops it to go";
  if (rewritten) violation = "wrote with a record of Claude's that nothing had read";
}

/** The send is over: what it saw on the way tells nothing more, and would only be another state. */
function end(as: "sent" | "refused"): void {
  step = as;
  clock = 0;
  calledOff = sawStop = wordsChanged = rewritten = false;
  names = "ours";
  wordsSeen = null;
  sawLast = "tip";
  saidLast = "redrawing";
  redraw = newSend();
}

function ask(): void {
  sawLast = "tip";
  saidLast = "redrawing";
  void redraw.passes(check, still).then((passed) => {
    if (!passed) {
      if (saidLast === "redrawing" && still() && clock < REDRAW_WAIT_MS) violation = "gave up early";
      end("refused");
    } else if (step === "paste") {
      step = "paste again";
      ask();
    } else if (step === "paste again") {
      write("tip");
      pastes += 1;
      step = "Enter";
      redraw.waited = false;
      ask();
    } else {
      write("ours");
      enters += 1;
      end("sent");
    }
  });
}
ask();

/** `claudeInputLook` over the reads of one look, whose colours were read with `middle`. */
function answer(first: Box, middle: Box, last: Box): ClaudeInputLook {
  const at = step === "Enter" ? "Enter" : "paste";
  const typed = (read: Box): boolean | null => read === "empty" || read === "missing" ? false : read === "torn" || read !== middle ? null : read !== "tip";
  if (at === "Enter") for (const read of [first, last]) redraw.shows(wordsOf(read), typed(read));
  const says = claudeLookSays({
    at,
    reads: [boxOf(first), boxOf(last)],
    settled: middle === last,
    typed: typed(last),
    holds: at === "Enter" && (last === "ours" || last === "another") && redraw.only(wordsOf(last)),
    again: redraw.waited,
  });
  if (at === "paste" && says === "ready") redraw.untyped(last === "missing" ? null : wordsOf(last));
  return says;
}

/**
 * The look has made its reads: `early`, the one between them shows the last one's box already. Our paste is on none before
 * it is written. A box that only the first read shows counts for what it stops and for its words alone, so the values left
 * out there say what one of these does: `torn`, `empty` and `missing` nothing, `foreign` a stop before the paste and other
 * words after it, `taken` other words.
 */
export const finishLook = (
  first: "tip" | "ours" | "words" | "another" | "dialog",
  last: "tip" | "torn" | "ours" | "words" | "taken" | "another" | "dialog" | "foreign" | "empty" | "missing",
  early: boolean,
): void => {
  if (settleLook === null || (pastes === 0 && (first === "ours" || last === "ours"))) return;
  const done = settleLook;
  settleLook = null;
  const middle = early ? last : first;
  sawLast = last;
  for (const read of [first, last]) {
    if (read === "dialog" || (step !== "Enter" && (read === "foreign" || read === "another"))) sawStop = true;
    if (step !== "Enter" || wordsChanged || !(read === "ours" || read === "words" || read === "another" || read === "foreign" || (read === "taken" && middle === "taken"))) continue;
    if (wordsSeen !== null && wordsSeen !== read) wordsChanged = true;
    wordsSeen = wordsChanged ? null : read;
  }
  done(answer(first, middle, last));
};

/** Claude writes its record several times a turn: its status, the conversation's name, or another conversation. */
export const finishRecord = (again: boolean): void => {
  if (settleRecord === null) return;
  const done = settleRecord;
  settleRecord = null;
  rewritten = again;
  done();
};

/** `reads`: the conversation that the record names to the next check. */
export const finishPause = (reads: "ours" | "another"): void => {
  if (settlePause === null) return;
  const done = settlePause;
  settlePause = null;
  clock += 600;
  names = reads;
  done();
};

export const callOff = (): void => { if (settleLook !== null || settleRecord !== null || settlePause !== null) calledOff = true; };

export const noForbiddenWrite = (): boolean => violation === null && pastes <= 1 && enters <= pastes;
export const oneSecondInAll = (): boolean => !overlong;
