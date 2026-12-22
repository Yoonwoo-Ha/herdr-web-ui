/**
 * Formal TLA-ts model of finding the conversation of a Codex pane (`apps/host/agents/codex/codex-held-through.ts`, used by
 * `loadedCodexView` in `apps/host/agents/codex/codex-display-store.ts`).
 *
 * Imports and drives the production `heldThrough` and `holderKey`. A look reads the lock file's time, who has the lock and
 * when that process started, each at a moment of its own, and Codex's store is read at one more. Between any two of them
 * Codex can close the thread, end or crash, another Codex can open the thread, and a new one can get the number of one that
 * ended.
 *
 * Verifies:
 * - `answersForTheHolder`: a conversation is given only if the process the first look named has the thread at a moment
 *   from the reading of the store on.
 * - `answersWhenNothingMoves`: it is given when no Codex did anything during the lookup.
 *
 * Bounds: 1 thread, 3 processes (two running at first, which started at the same moment, and one that gets the first
 * one's number), and the thread opened twice, or 4 times with the larger bounds. By the rules of Codex's code (codex-rs
 * rust-v0.179.0, rollout/src/writer_lock.rs): it removes the file as it closes a thread, unless another process is busy
 * with the folder, a crash leaves it, and whoever opens the thread next takes a file that is there without changing its
 * time.
 *
 * Left out: a thread that its process closes and opens again, which is the same process still, so the rule allows it. The
 * lock file's time tells it when the file was made anew, which `codex-cut-id-platforms.test.ts` checks. Also what makes a
 * holder count (its command, its socket) and what the store says, which stand in `codex-display-store.ts` and its tests.
 *
 * Traceability: `apps/host/agents/codex/codex-held-through.ts`, `apps/host/agents/codex/codex-display-store.ts` (`holding`)
 */
import { heldThrough, holderKey, type Look } from "../apps/host/agents/codex/codex-held-through.ts";
import { FULL } from "./bounds.ts";

/** `heir`: started once `first` had ended, under its number */
type Codex = "first" | "other" | "heir";
interface Named extends Look { readonly process: Codex }

const OPENED = FULL ? 4 : 2;
let firstRuns = true;
let otherRuns = true;
let heirRuns = false;
let holder: Codex | "nobody" = "first";
/** the lock file's time, 0 with no file */
let file = 1;
let made = 1;
let opened = 1;

let named: Codex | "nobody" = "nobody";
/** the process the first look named had the thread as the store was read, or has had it since */
let heldSince = false;
let answer: "looking" | "given" | "none" = "looking";
let moved = false;
/** the next read of the lookup, for `lookOn` to let happen */
let next: (() => void) | null = null;

const read = <T>(what: () => T): Promise<T> => new Promise((resolve) => { next = () => { resolve(what()); }; });
const runs = (codex: Codex): boolean => codex === "first" ? firstRuns : codex === "other" ? otherRuns : heirRuns;
const numbered = (number: number): Codex | "nobody" => number === 2 ? (otherRuns ? "other" : "nobody") : firstRuns ? "first" : heirRuns ? "heir" : "nobody";

async function look(): Promise<Named | null> {
  const loadedAt = await read(() => file);
  const pid = await read(() => holder === "nobody" ? 0 : holder === "other" ? 2 : 1);
  if (pid === 0) return null;
  const process = await read(() => numbered(pid));
  return process === "nobody" ? null : { process, key: holderKey({ pid, loadedAt }, process === "heir" ? 2 : 1) };
}

void heldThrough<Named, true>(look, ({ process }) => {
  named = process;
  heldSince = holder === process;
  return true;
}).then((found) => { answer = found === null ? "none" : "given"; });

export const lookOn = (): void => {
  if (next === null) return;
  const go = next;
  next = null;
  go();
};

/** `leavesFile`: another process was busy with the folder. */
export const closeThread = (leavesFile: boolean): void => {
  if (answer !== "looking" || holder === "nobody") return;
  moved = true;
  holder = "nobody";
  if (!leavesFile) file = 0;
};

export const openThread = (by: Codex): void => {
  if (answer !== "looking" || holder !== "nobody" || !runs(by) || opened === OPENED) return;
  moved = true;
  opened += 1;
  holder = by;
  if (by === named) heldSince = true;
  if (file > 0) return;
  made += 1;
  file = made;
};

/** With the thread still open it crashed: its lock goes and the file stays. */
export const end = (codex: Codex): void => {
  if (answer !== "looking" || !runs(codex)) return;
  moved = true;
  if (codex === "first") firstRuns = false;
  else if (codex === "other") otherRuns = false;
  else heirRuns = false;
  if (holder === codex) holder = "nobody";
};

let heirCame = false;
export const heirStarts = (): void => {
  if (answer !== "looking" || firstRuns || heirCame) return;
  moved = true;
  heirCame = true;
  heirRuns = true;
};

export const answersForTheHolder = (): boolean => answer !== "given" || heldSince;
export const answersWhenNothingMoves = (): boolean => answer !== "none" || moved;
