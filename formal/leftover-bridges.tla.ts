/**
 * Formal TLA-ts model of `LeftoverBridges` (`apps/host/services/machines/leftover-bridges.ts`).
 *
 * Imports and drives the production class directly: the older bridges found running on one PC, and the checks that let
 * them go. A question is in flight between the check that asks it, `pcReads` (the PC looks at the process) and `answers`,
 * so a bridge can end, a second one be found, a page ask again and the connection end in the middle of it.
 *
 * Verifies:
 * - `aRunningOneIsNamed`: while a bridge that was found still runs, the row names one, and it is one found.
 *   One an older Ovis elsewhere started again unasked counts once an answer told of it.
 * - `aGoneOneIsLetGo`: once a page or a connect asked after a bridge ended, and every question since was answered, the row
 *   does not name it.
 *
 * Bounds: 1 PC, 2 bridges (the second under a pid of its own or, once the first ended, under the first's; found by this
 * app, started again elsewhere once the first ended, or both), 2 connections,
 * 1 page, 1 question the PC never answers (so the end of a check after its second turn, with
 * a page that asks during that turn, is left to bridge-fallback.test.ts). Left out: what the PC is asked and how its answer is read
 * (bridge-proof.ts leftoverNow, tested against real processes), a bridge started
 * again after the PC was asked (it is not known until something finds it), and a PC whose row moves to another address.
 *
 * An answer over a connection that ended may be anything (the row can have moved to another PC and back meanwhile), so
 * what the PC read is followed only while its connection lasts.
 *
 * Traceability: `apps/host/services/machines/leftover-bridges.ts`, `checkLeftovers` in `apps/host/services/machines/machines.ts`
 */
import { LeftoverBridges } from "../apps/host/services/machines/leftover-bridges.ts";

interface Bridge { readonly name: 0 | 1; readonly pid: number; readonly birth: { readonly value: string } }
interface Link { readonly nr: number }
interface Question { readonly link: number; readonly about: 0 | 1; read: "runs" | "gone" | "back" | null; readonly settle: (now: "runs" | "gone" | Bridge) => void; readonly fail: (error: Error) => void }

/** each bridge: not there yet, found and running, or ended */
const life: ("none" | "runs" | "ended")[] = ["none", "none"];
/** this app knows of that bridge: it found it, or an answer told of it */
const known = [false, false];
/** the second one is the first, started again elsewhere: that PC's registration names it */
let cameBack = false;
let secondPid = 2;
/** a page or a connect asked since that bridge ended, and nothing asked since went unanswered */
const askedSince = [false, false];
const questions: Question[] = [];
let link: Link | null = null;
const PAGES = 1;
let links = 0;
let pages = 0;
let failed = false;

const bridges = new LeftoverBridges<Bridge, Link>(
  (over, bridge) => new Promise<"runs" | "gone" | Bridge>((settle, fail) => { questions.push({ link: over.nr, about: bridge.name, read: null, settle, fail }); }),
  () => {},
);

function ask(): void {
  const over = link;
  if (over === null) return;
  for (const name of [0, 1] as const) if (life[name] === "ended") askedSince[name] = true;
  void bridges.check(over, () => link === over);
}

export const connects = (): void => {
  if (link !== null || links >= 2) return;
  links += 1;
  link = { nr: links };
  ask();
};

/** What was asked over it is not answered for this row any more: only the next connect's questions count. */
export const connectionEnds = (): void => {
  if (link === null) return;
  link = null;
  for (const question of questions) question.read = null;
  askedSince[0] = false;
  askedSince[1] = false;
};

export const pageAsks = (): void => {
  // with nothing found there is nothing to ask
  if (link === null || pages >= PAGES || life[0] === "none") return;
  pages += 1;
  ask();
};

export const firstIsFound = (): void => {
  if (life[0] !== "none") return;
  life[0] = "runs";
  known[0] = true;
  bridges.found({ name: 0, pid: 1, birth: { value: "0" } });
};

export const secondIsFound = (samePid: boolean): void => {
  if (life[0] === "none" || known[1] || life[1] === "ended") return;
  if (life[1] === "none") {
    if (samePid && life[0] === "runs") return;
    secondPid = samePid ? 1 : 2;
  } else if (samePid) return;
  life[1] = "runs";
  known[1] = true;
  bridges.found({ name: 1, pid: secondPid, birth: { value: "1" } });
};

export const firstIsStartedAgain = (samePid: boolean): void => {
  if (life[0] !== "ended" || life[1] !== "none") return;
  life[1] = "runs";
  cameBack = true;
  secondPid = samePid ? 1 : 2;
};

export const bridgeEnds = (name: 0 | 1): void => {
  if (life[name] === "runs") life[name] = "ended";
};

export const pcReads = (at: 0 | 1): void => {
  const question = questions[at];
  if (question === undefined || question.read !== null || question.link !== link?.nr) return;
  question.read = life[question.about] === "runs" ? "runs" : question.about === 0 && cameBack && life[1] === "runs" ? "back" : "gone";
};

export const answers = (at: 0 | 1, how: "read" | "no answer" | "about another PC"): void => {
  const question = questions[at];
  if (question === undefined) return;
  const live = question.link === link?.nr;
  if (how === "read" && question.read === null) return;
  // over an ended connection the worst answer is that it is gone: no answer there says no more than a check left unfinished
  if (live === (how === "about another PC")) return;
  if (how === "no answer") {
    if (failed) return;
    failed = true;
    askedSince[0] = false;
    askedSince[1] = false;
  }
  questions.splice(at, 1);
  if (how === "no answer") question.fail(new Error("no answer"));
  else if (how === "about another PC" || question.read === null) question.settle("gone");
  else if (question.read === "back") {
    known[1] = true;
    question.settle({ name: 1, pid: secondPid, birth: { value: "1" } });
  } else question.settle(question.read);
};

export const aRunningOneIsNamed = (): boolean => {
  const shown = bridges.shown();
  return life.every((state, name) => state !== "runs" || !known[name] || (shown !== undefined && known[shown.name] === true));
};

export const aGoneOneIsLetGo = (): boolean => {
  const shown = bridges.shown();
  return questions.length > 0 || shown === undefined || !askedSince[shown.name];
};
