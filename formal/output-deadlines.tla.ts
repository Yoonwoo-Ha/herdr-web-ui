/**
 * Drive the production OutputWindow from its first pause until the deadline.
 * One viewer can wait through an ACK stall. A shared pane cannot. Neither
 * can stay paused forever by acknowledging a byte just before each deadline.
 *
 * Bounds: a single write with no extra wire delay, one viewer or shared,
 * up to one ACK probe and one deadline probe. No join or large frame.
 */
import {
  OUTPUT_HIGH_BYTES,
  OUTPUT_PAUSE_ALONE_MAX_MS,
  OUTPUT_PAUSE_MAX_MS,
  OUTPUT_STALL_MS,
  OutputWindow,
} from "../apps/host/terminal/output-window.ts";

const stream = new OutputWindow(undefined, "current");
let started = false;
let alone = false;
let acked = false;
let progressed = false;
let checked = false;
let correct = true;

export const pause = (onlyViewer: boolean): void => {
  if (started) return;
  started = true;
  alone = onlyViewer;
  stream.write(OUTPUT_HIGH_BYTES);
  if (stream.check(0, 0, 0, alone) !== "pause") correct = false;
};

export const acknowledge = (kind: "new" | "duplicate" | "stale"): void => {
  if (!started || acked || checked) return;
  acked = true;
  progressed = kind === "new";
  // A byte of progress restarts the stall timer at this check. The total
  // pause still starts at zero, even if the viewer is alone.
  const accepted = stream.acknowledge(kind === "stale" ? "previous" : "current", kind === "duplicate" ? 0 : 1);
  if (accepted !== (kind !== "stale") || stream.acknowledged !== (progressed ? 1 : 0)) correct = false;
  if (stream.check(0, OUTPUT_STALL_MS - 1, 0, alone) !== "pause") correct = false;
};

export const probe = (atDeadline: boolean): void => {
  if (!started || checked) return;
  checked = true;
  const deadline = alone ? OUTPUT_PAUSE_ALONE_MAX_MS
    : Math.min(OUTPUT_PAUSE_MAX_MS, OUTPUT_STALL_MS + (progressed ? OUTPUT_STALL_MS - 1 : 0));
  const verdict = stream.check(0, deadline - (atDeadline ? 0 : 1), 0, alone);
  if (verdict !== (atDeadline ? "stop" : "pause")) correct = false;
};

export const honorsPauseAndStallDeadlines = (): boolean => correct;
