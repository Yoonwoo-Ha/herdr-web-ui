/**
 * Formal TLA-ts model of `QuestionBook` (`apps/host/services/notify/question-book.ts`).
 *
 * Imports and drives the production `QuestionBook` directly, around one terminal whose agent asks up to twice and which
 * may move to another pane ID and close. What its runtime tells of it are frames that arrive in order, and rosters that
 * may be read ahead of them. `hear`, `readRoster`, `ask` and `forget` keep the order of `statusChanged`, `moved`,
 * `seed`, `ask` and `forget` in `apps/host/services/notify/push.ts`. Everything unheard goes by three ways:
 * - `linkDrops` and `linkReturns`: a remote PC's link, or herdr's events for a time of unknown length;
 * - `shortGap`: this PC's own stream is opened anew, and the next roster is measured against what was last heard;
 * - `ovisStops` and `ovisStarts`: another server, which has only what the book saved.
 *
 * Verifies:
 * - `nothingWrongWasTold`: no device hears of one asking twice, whatever was missed or restarted, and none hears of an
 *   asking after Ovis learned that it was over.
 * - `everyWaitingQuestionWasTold`: at rest (all heard, no alert on its wait) every device has heard of the asking the
 *   terminal waits on.
 * - `theBookHoldsWhatWaits`: at rest the book has that asking under the pane's present ID, and nothing else.
 *
 * Bounds: 1 terminal, 2 pane IDs, 2 askings, 1 device, and two of: a move, a close, a restart, a lost link, a short
 * gap. With `--full` three of these together, and 2 devices, told in turn. Left out: a server that ends while a push is on its way (told once more),
 * failed deliveries, muting, a herdr whose counts begin anew, questions without marks (a card drawn on the screen, an
 * agent that reports its own status), which are taken for the same one, a short gap between a remote PC's Ovis and its
 * herdr, which nothing tells of here, and a gap that begins between a roster and the move it overtook, milliseconds
 * apart: a question asked just before that move could be told under both IDs.
 *
 * Known weakness, kept out of the search: a question has its mark from the first roster after it was asked. If it is
 * answered and another one asked before any roster was read, and neither change was heard, the two look the same.
 *
 * Traceability: `apps/host/services/notify/question-book.ts`, `apps/host/services/notify/push.ts`
 */
import { QuestionBook, type SavedQuestion } from "../apps/host/services/notify/question-book.ts";
import { FULL } from "./bounds.ts";

type Pane = "a" | "b";
type Device = "phone" | "desk";
type Frame = { readonly says: "asks" | "works" | "moved" | "closed"; readonly pane: Pane; readonly asking: number };

const TERMINAL = "t";
const DEVICES: readonly Device[] = FULL ? ["phone", "desk"] : ["phone"];
const ASKINGS = 2;

/** The terminal: the pane ID it has (null once closed), the asking it waits on (0: none), and its runtime's count of changes. */
let at: Pane | null = "a";
let waits = 0;
let asked = 0;
let changes = 0;
let moved = false;
/** how many of a move, a close, a restart, a lost link and a short gap this run had */
let troubles = 0;
const troubled = (): boolean => troubles >= (FULL ? 3 : 2);

/** whose rosters are read: this PC's, or a remote one's; unknown until the first */
let kind: "mine" | "remote" | null = null;
let frames: Frame[] = [];
let linkUp = true;
let dropped = false;
let gapped = false;
let restarted = false;
let running = true;
/** nobody listened for a while, and no roster was read since */
let missed = false;
/** the same for a gap in this PC's own stream, after which a status that differs from the last one heard is told as an event */
let replay = false;
/** a roster was read ahead of a move that is still on its way */
let overtook = false;

/** What push.ts has in memory: whether each pane was last heard asking, and the alert on its wait. */
let heard: Partial<Record<Pane, boolean>> = { a: false };
let alarms: Partial<Record<Pane, { readonly asking: number; readonly to: readonly string[] }>> = {};
/** the asking each question in the book stands for, which the book itself does not know */
let meant: Partial<Record<Pane, number>> = {};
let disk: readonly SavedQuestion[] = [];
const openBook = (): QuestionBook => new QuestionBook(disk, (questions) => { disk = questions; });
let book = openBook();

const told: Record<Device, number[]> = { phone: [0, 0, 0], desk: [0, 0, 0] };
/** Ovis learned that this asking and those before it are over */
let overUpTo = 0;
let violation: string | null = null;

function without<T>(of: Partial<Record<Pane, T>>, pane: Pane): Partial<Record<Pane, T>> {
  const other = pane === "a" ? "b" : "a";
  const kept = of[other];
  return kept === undefined ? {} : { [other]: kept };
}

function forget(pane: Pane): void {
  alarms = without(alarms, pane);
  heard = without(heard, pane);
  meant = without(meant, pane);
  book.over(pane);
}

function ask(pane: Pane, asking: number, before?: { readonly owed: readonly string[] }, mark?: { readonly at: number }): void {
  alarms = without(alarms, pane);
  const to = DEVICES.filter((device) => before?.owed.includes(device) ?? true);
  if (before) book.owe(pane, to);
  else {
    book.asked(pane, to, { terminal: TERMINAL, mark });
    meant = { ...meant, [pane]: asking };
  }
  if (to.length > 0) alarms = { ...alarms, [pane]: { asking, to } };
}

function hear({ says, pane, asking }: Frame): void {
  const before = heard[pane];
  // two IDs are two terminals to Ovis until a roster or a move says otherwise: a word of one teaches nothing of the other's question
  const teaches = before !== undefined && heard[pane === "a" ? "b" : "a"] === undefined;
  if (says === "closed") {
    overUpTo = Math.max(overUpTo, asking);
    forget(pane);
  } else if (says === "moved") {
    if (heard.a === undefined) return;
    if (heard.b !== undefined && (heard.a || heard.b)) { forget("a"); return; }
    const alarm = alarms.a, asks = heard.a, stoodFor = meant.a;
    forget("b");
    book.moved("a", "b");
    heard = { b: asks };
    alarms = alarm === undefined ? {} : { b: alarm };
    meant = stoodFor === undefined ? {} : { b: stoodFor };
  } else if (says === "asks") {
    // a new server cannot tell the question it was left from another: the first roster does
    if (before === undefined && book.has(pane)) return;
    heard = { ...heard, [pane]: true };
    // the same word again: it does not say that the question before was answered
    if (before === true) return;
    if (teaches) overUpTo = Math.max(overUpTo, asking - 1);
    ask(pane, asking);
  } else {
    if (teaches) overUpTo = Math.max(overUpTo, asking);
    heard = { ...heard, [pane]: false };
    if (before === false) return;
    alarms = without(alarms, pane);
    meant = without(meant, pane);
    book.over(pane);
  }
}

/** `news`: the roster may tell what no event did. `unheard`: a change may have gone unheard before it. */
function seed(news: boolean, unheard: boolean): void {
  if (unheard) book.unheard(() => true);
  if (at !== null) {
    const pane = at;
    const mark = { at: changes };
    const held = book.has(pane);
    book.follow(pane, TERMINAL, (other) => other !== pane);
    if (!held && book.has(pane)) meant = { ...meant, [pane]: meant[pane === "a" ? "b" : "a"] };
    const found = book.read(pane, heard[pane], waits !== 0, { terminal: TERMINAL, ...(waits === 0 ? {} : { mark }) }, news);
    if (found === "over") {
      alarms = without(alarms, pane);
      heard = { ...heard, [pane]: false };
    } else if (found !== null) {
      heard = { ...heard, [pane]: true };
      ask(pane, waits, found === "new" ? undefined : found, mark);
    }
    if (!book.has(pane)) meant = without(meant, pane);
    if (heard[pane] === undefined) heard = { ...heard, [pane]: waits !== 0 };
  }
  if (at !== "a") forget("a");
  if (at !== "b") forget("b");
}

/** The known weakness: the roster shows another asking than the one the book has, which it has no mark of. */
function mistakable(): boolean {
  return waits !== 0 && disk.some(({ pane, mark }) => mark === undefined && meant[pane as Pane] !== undefined && meant[pane as Pane] !== waits && (heard[pane as Pane] !== false));
}

const listened = (): boolean => running && linkUp;
function say(says: Frame["says"], pane: Pane, asking: number): void {
  if (listened()) frames = [...frames, { says, pane, asking }];
}

export const asks = (): void => {
  if (at === null || waits !== 0 || asked >= ASKINGS) return;
  asked += 1;
  waits = asked;
  changes += 1;
  say("asks", at, waits);
};

export const isAnswered = (): void => {
  if (at === null || waits === 0) return;
  changes += 1;
  say("works", at, waits);
  waits = 0;
};

export const moves = (): void => {
  if (at !== "a" || moved || troubled()) return;
  troubles += 1;
  moved = true;
  at = "b";
  say("moved", "a", 0);
};

export const closes = (): void => {
  if (at === null || troubled()) return;
  troubles += 1;
  say("closed", at, asked);
  at = null;
  waits = 0;
};

export const frameArrives = (): void => {
  const [first, ...rest] = frames;
  if (first === undefined) return;
  frames = rest;
  if (rest.length === 0) overtook = false;
  hear(first);
};

/** `mine`: this PC's roster, read at any time. Else a remote PC's that no frame raced, or the one after herdr's events were lost. */
export const rosterArrives = (mine: boolean): void => {
  if (!listened() || mistakable() || kind === (mine ? "remote" : "mine")) return;
  kind = mine ? "mine" : "remote";
  const lost = missed, again = replay, learned = overUpTo;
  missed = replay = false;
  overtook = frames.some(({ says }) => says === "moved");
  if (mine) seed(false, true);
  if (!mine || lost) seed(true, lost);
  if (mine && again && at !== null && heard[at] !== (waits !== 0)) hear({ says: waits === 0 ? "works" : "asks", pane: at, asking: waits === 0 ? asked : waits });
  // frames still on their way are taken for newer than this roster: only without them does it teach what is over
  overUpTo = frames.length > 0 ? learned : Math.max(overUpTo, waits === 0 ? asked : waits - 1);
};

export const linkDrops = (): void => {
  if (!listened() || overtook || dropped || troubled()) return;
  troubles += 1;
  dropped = true;
  linkUp = false;
  frames = [];
  missed = true;
};

export const linkReturns = (): void => {
  if (running) linkUp = true;
};

export const shortGap = (): void => {
  if (!listened() || overtook || kind === "remote" || gapped || frames.length === 0 || troubled()) return;
  troubles += 1;
  gapped = true;
  kind = "mine";
  frames = [];
  replay = true;
};

export const ovisStops = (): void => {
  if (!running || restarted || troubled()) return;
  troubles += 1;
  restarted = true;
  running = false;
  frames = [];
  heard = {};
  alarms = {};
  replay = overtook = false;
  missed = true;
};

export const ovisStarts = (): void => {
  if (running) return;
  running = linkUp = true;
  book = openBook();
};

/** The wait of an alert is far longer than a frame's way here. The devices are alike, so the phone is told first. */
export const alarmRings = (device: Device): void => {
  if (!running || frames.length > 0 || (listened() && (missed || replay))) return;
  const pane: Pane = alarms.a?.to.includes(device) ? "a" : "b";
  const alarm = alarms[pane];
  if (!alarm?.to.includes(device) || (device === "desk" && alarm.to.length > 1)) return;
  const { asking } = alarm;
  if (told[device][asking]! > 0) violation ??= `asking ${String(asking)} was told twice`;
  if (asking <= overUpTo) violation ??= `asking ${String(asking)} was told after Ovis learned that it was over`;
  told[device][asking] = told[device][asking]! + 1;
  const to = alarm.to.filter((other) => other !== device);
  alarms = to.length === 0 ? without(alarms, pane) : { ...alarms, [pane]: { asking, to } };
  book.told(pane, device);
};

const atRest = (): boolean => listened() && !missed && !replay && frames.length === 0 && alarms.a === undefined && alarms.b === undefined;

export const nothingWrongWasTold = (): boolean => violation === null;
export const everyWaitingQuestionWasTold = (): boolean => !atRest() || waits === 0 || DEVICES.every((device) => told[device][waits] === 1);
export const theBookHoldsWhatWaits = (): boolean => !atRest() || book.panes().join() === (waits === 0 ? "" : at);
