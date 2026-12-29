import { isUtf8 } from "node:buffer";
import { type Cell, cells as cellsOf } from "../agents/screen.ts";
import { AHEAD, type Grid, type Look, type Reader, same, type Terminal } from "./terminal.ts";

/** An update of the screen as herdr writes it. Between two of them stand the modes, and where the cursor is. */
const BEGIN = "\x1b[?2026h", DONE = "\x1b[?2026l";
/** How a hold ends: the screen it began with is back, and its last words stand there. */
export const LEFT = "\x1b[?1049l";
const MODES = new RegExp(`${"\x1b"}\\[(?:\\?(\\d+)[hl]|([<>])[\\d;]*([um])|\\d* q)`, "g");
/** The first part of a sequence whose rest is still to come. */
const CUT = new RegExp(`${"\x1b"}(?:\\[[<=>?]?[\\d;]*[$ ]?)?$`);
/** How long a whole screen is waited for before it is asked for again, and herdr's window needs to give its panes their sizes. */
const AGAIN_MS = 300, LAID_OUT_MS = 250;
/**
 * How long a hold's first screen is waited for with what is typed, and then for a word that herdr did not let it in: it
 * says so at once when it has answered, and its command waits 5 s for that answer.
 */
const READY_MS = 2_000, LET_IN_MS = 8_000;
/**
 * How long what is typed into a hold needs to the pane: an arrow goes another way, and would overtake it. An Esc herdr
 * holds back for 150 ms, as more may belong to it, and a long paste it reads in small parts.
 */
const throughMs = (part: string): number => (part.endsWith("\x1b") || part.endsWith("\x1b[") ? 200 : 40) + part.length / 2_000;
/** What nobody typed or pressed: where a mouse without a button down is, and whether the screen has the focus. It holds no arrow up. */
const REPORTS = new RegExp(`^(?:${"\x1b"}\\[(?:[IO]|<(?:3[59]|4[37]|5[159]|63);\\d+;\\d+M))+$`);
/** How often it is seen whether herdr's window has given the pane another place. */
const LOOK_MS = 2_000;

/**
 * What a command prints is given on so, a character for each byte. `update`: it is one, of a screen of that size, and
 * paints all of it or not. Left out where the command does not say.
 */
export type Took = (part: string, update?: Grid & { whole: boolean }) => void;

/** One of herdr's own commands that hold a terminal open. */
export interface Hold {
  /** Settles once it is over, by itself or let go of, and all it had to say has been given on. */
  over: Promise<unknown>;
  /** Throws where the command cannot have got it. herdr has it only if it has let the command in. */
  type(bytes: Uint8Array): void | Promise<void>;
  size(grid: Grid): void;
  /** Has the whole screen painted once more. */
  paint(): void;
  /** Goes, once all that was said to it is through. */
  leave(): void;
  kill(): void;
}

/** How herdr says that somebody else holds the terminal. */
const THEIRS = /taken over|already has an attached client/;
/** So many looks lie between two at whether they still do: each is an attach that is refused. */
const LOOKS = 2;

/** What is asked of herdr about the pane. */
export interface Asked {
  hold(grid: Grid, take: boolean, took: Took): Hold;
  /** Looks on while somebody else holds it, who has given it that size. */
  watch?(grid: Grid, take: boolean, took: Took): Hold;
  /** The size it has now. */
  size(): Promise<Grid>;
  /** The one it is to have where nobody wants another. */
  own(): Promise<Grid>;
  /** Changes when herdr's window gives the pane another place. */
  place(): Promise<string>;
  /** What stands in it now, with its styles. */
  screen(): Promise<string>;
  /** Presses an arrow, and shows the end of the pane as anything typed does. */
  arrow(name: string): Promise<unknown>;
}

/** Some programs read an arrow in a way of their own (less, vim, some shells). herdr tells nobody that they do, and sends it so only where it is asked to press it. */
const ARROWS: ReadonlyMap<string, string> = new Map([["\x1b[A", "up"], ["\x1b[B", "down"], ["\x1b[C", "right"], ["\x1b[D", "left"]]);
const PASTES = "\x1b[200~", PASTED = "\x1b[201~";
/** What is typed is cut at these. */
const MARKS = new RegExp(`(${"\x1b"}\\[(?:20[01]~|[A-D]))`);

/**
 * herdr writes a cell in reverse with its colours put in, and has none for those of the terminal itself but what its last
 * window told it, or black on white: on a page with other ones the cursor Claude Code draws cannot be seen. Such a pair
 * goes back to plain reverse. Which one it is herdr tells when it is asked for the screen: there the cell has no colours.
 */
const PAINTED = new RegExp(`${"\x1b"}\\[(?:(\\d+);(\\d+)H|(0(?:;[1-9](?::\\d)?)*;)38;2;(\\d+);(\\d+);(\\d+);48;2;(\\d+);(\\d+);(\\d+)m)`, "g");
/** The rows an update paints. Behind the last place stands only whether the cursor is seen there. */
const ROWS = new RegExp(`${"\x1b"}\\[(\\d+);\\d+H(?!${"\x1b"}\\[(?:\\?|\\d* q))`, "g");
/** Two colours as one number, and the same two the other way round. */
const pairOf = (...parts: readonly string[]): number => parts.reduce((all, part) => all * 256 + Number(part), 0), swapped = (pair: number): number => pair % 2 ** 24 * 2 ** 24 + Math.floor(pair / 2 ** 24);
/** How many pairs are looked up at once, how often at most, how long what was painted before herdr answered is on its way, and how long an answer holds. */
const PAIRS = 100, LOOKED_UP_MS = 1_000, PAINTED_MS = 50, HOLDS_MS = 10_000;

/** herdr makes no terminal smaller. */
const least = ({ columns, rows }: Grid): Grid => ({ columns: Math.max(4, columns), rows: Math.max(2, rows) });

const PLACE = new RegExp(`${"\x1b"}\\[(\\d+);(\\d+)H`);
/** Letters not every terminal gives the same cells: pictures, flags, and those that are newer than this program. */
const MAYBE_TWO = /[\p{Extended_Pictographic}\p{RI}\p{Cn}]/gu;
/** How many cells they have; those for private use, as in the prompts of shells, one each. */
const cells = (text: string): number => Bun.stringWidth(text.replace(/\p{Co}/gu, " "));
/**
 * Whether an update paints every cell of a screen of this size, and none beside it: it may have been painted before the
 * size it has now. herdr says the place of what stands after a letter that may have two cells.
 */
function isWhole(update: string, { columns, rows }: Grid): boolean {
  /** For each row the first cell after those that are painted. */
  const next = new Map<number, number>(), parts = Buffer.from(update, "latin1").toString().split(PLACE);
  for (let at = 1; at < parts.length; at += 3) {
    const row = Number(parts[at]), column = Number(parts[at + 1]), text = Bun.stripANSI(parts[at + 2]!), most = cells(text.replace(MAYBE_TWO, "  "));
    if (most === 0) continue;
    if (row > rows || column + cells(text.replace(MAYBE_TWO, "")) > columns + 1) return false;
    if (column <= (next.get(row) ?? 1)) next.set(row, column + most);
  }
  return Array.from({ length: rows }, (_, row) => next.get(row + 1) ?? 0).every((end) => end > columns);
}

/** herdr takes 1 MiB at once at most. What is longer goes in several, none of which ends in the middle of a letter or of a line's end. */
export function inPieces(text: string, most = 1_000_000): string[] {
  const all: string[] = [];
  for (let from = 0, to: number; from < text.length; from = to) {
    to = from + most;
    if (to < text.length) to -= (/(?:[\xc0-\xff][\x80-\xbf]{1,3}|\r\n)$/.exec(text.slice(to - 3, to + 1))?.[0].length ?? 1) - 1;
    all.push(text.slice(from, to));
  }
  return all;
}
const PASTE = new RegExp(`(${"\x1b"}\\[200~)([^]*?)(${"\x1b"}\\[201~)`, "g");
/** Whether a key may be in it, as Backspace is where a keyboard writes a line anew; a tab and a line's end are text too. */
const hasKeys = (bytes: Uint8Array): boolean => bytes.some((byte) => byte < 0x20 ? byte !== 0x09 && byte !== 0x0a && byte !== 0x0d : byte === 0x7f);
/**
 * A longer paste would be thrown away as a whole: each piece is one of its own. A text that is none herdr hands on letter
 * by letter, 1,024 at once at most, and throws away the rest where it falls behind. So one that may be longer goes as a
 * paste too: herdr leaves the brackets out where the program asked for none. Not one with keys in it, which would do
 * nothing there, nor one that begins or ends within a letter, which herdr would throw away as a paste.
 */
function pastes(bytes: Uint8Array): Uint8Array {
  if (bytes.length <= 1_024) return bytes;
  const text = Buffer.from(bytes).toString("latin1"), all = hasKeys(bytes) || !isUtf8(bytes) ? text : `\x1b[200~${text}\x1b[201~`;
  return Buffer.from(all.replace(PASTE, (_, begin: string, text: string, end: string) => inPieces(text).map((piece) => begin + piece + end).join("")), "latin1");
}

/**
 * A terminal of herdr 1, through one of its own commands. herdr lets only one in, so it is one for all who look
 * here. It holds the terminal at a size of its own: the one somebody wants, else that of the pane itself, which it also
 * leaves behind, as herdr gives the size back only where a window of its own is open. While another program is in, as
 * today's screens of this Ovis, it looks on.
 */
export async function herdrTerminal(asked: Asked, wanted: Grid | null, take: boolean): Promise<Terminal> {
  /** `waits`: for a whole screen. `ahead`: what it was sent and has not read. */
  const readers = new Map<Reader, { waits: boolean; ahead: number }>();
  const modes = new Map<string, string>();
  // in this order: a window that changes meanwhile is found to have done so. What is taken from somebody has their size
  // until then: it is asked for once more
  let place = take ? "" : await asked.place(), own = least(await asked.own());
  if (wanted) wanted = least(wanted);
  let grid = wanted ?? own, rest = "", words = "", over = false, again: ReturnType<typeof setTimeout> | undefined;
  /** Whether somebody else holds it, and this only looks on. `shows`: it has shown something. */
  let theirs = false, shows = false;

  const give = (reader: Reader, state: { ahead: number }, text: string): void => {
    if (!text) return;
    const bytes = Buffer.from(text, "latin1");
    state.ahead += bytes.length;
    reader.print(bytes);
  };
  const keep = (text: string): void => {
    for (const [mode, number, stack, kind] of text.matchAll(MODES)) {
      if (number === "25" || number === "2026") continue;
      const name = number ?? kind ?? "cursor";
      // the last one said counts, so it is said last to who comes later too
      modes.delete(name);
      if (stack !== "<") modes.set(name, mode);
    }
  };
  /** The pair that stands for plain reverse, and the one for no colours at all, which herdr writes only where a program set its own. */
  let reversed: number | null = null, normal: number | null = null;
  /** Where the pairs stand that are still to be looked up, the last ones painted, and those that have been. */
  const asks = new Map<number, { row: number; column: number; behind: string }>(), known = new Set<number>();
  let knownTill = 0, lookedUp = false, normalStands = false;
  const plain = (update: string): string => {
    if (performance.now() > knownTill) {
      known.clear();
      // nor does herdr write it any more where its window has the same colours by now
      if (!normalStands) normal = null;
      normalStands = false;
      knownTill = performance.now() + HOLDS_MS;
    }
    if (asks.size > 0) {
      const rows = new Set(Array.from(update.matchAll(ROWS), ([, row]) => Number(row)));
      for (const [pair, { row }] of asks) if (rows.has(row)) asks.delete(pair);
    }
    let row = 1, column = 1, from = 0;
    const all = update.replace(PAINTED, (style: string, toRow: string | undefined, toColumn: string, before: string, r: string, g: string, b: string, r2: string, g2: string, b2: string, at: number) => {
      if (toRow) {
        [row, column, from] = [Number(toRow), Number(toColumn), at + style.length];
        return style;
      }
      const pair = pairOf(r, g, b, r2, g2, b2);
      if (!known.has(pair) && !asks.has(pair)) {
        if (asks.size === PAIRS) asks.delete(asks.keys().next().value!);
        asks.set(pair, { row, column, behind: update.slice(from, at) });
      }
      if (pair === normal) normalStands = true;
      return pair === reversed ? `\x1b[${before}7m` : style;
    });
    if (asks.size > 0 && !lookedUp) void lookUp();
    return all;
  };
  const lookUp = async (): Promise<void> => {
    lookedUp = true;
    const all = [...asks], lines = (await asked.screen().catch(() => null))?.split("\n"), was = reversed;
    // a cell that changed before herdr answered is painted by then, and its pair no longer asked for there
    await Bun.sleep(PAINTED_MS);
    const rows = new Map<number, Cell[]>();
    for (const [pair, spot] of lines ? all : []) {
      if (asks.get(pair) !== spot) continue;
      asks.delete(pair);
      known.add(pair);
      const line = rows.get(spot.row) ?? cellsOf(lines![spot.row - 1] ?? "");
      rows.set(spot.row, line);
      const column = spot.column + cells(Bun.stripANSI(Buffer.from(spot.behind, "latin1").toString()));
      let next = 1;
      const cell = line.find(({ char }) => (next += cells(char)) > column);
      // some letters have other widths in herdr than here: then it may be behind the end of the line
      if (!cell || cell.color || cell.back) continue;
      if (cell.inverse) reversed = pair;
      else normal = pair;
    }
    // among colours a program set for all of its screen, reverse is right as it comes
    if (normal !== null && (reversed === normal || reversed === swapped(normal))) reversed = null;
    if (reversed !== was && !over) {
      for (const state of readers.values()) state.waits = true;
      paint();
    }
    await Bun.sleep(LOOKED_UP_MS);
    lookedUp = false;
    if (asks.size > 0 && !over) void lookUp();
  };
  const show = (painted: string, says?: Grid & { whole: boolean }): void => {
    shows = true;
    ready.resolve();
    letIn.resolve(true);
    keep(painted);
    // painted before the size it has now
    if (says && !same(says, grid)) return;
    const update = plain(painted);
    const waiting = [...readers.values()].some(({ waits }) => waits), whole = waiting && (says ? says.whole : isWhole(update, grid));
    for (const [reader, state] of readers) {
      if (state.waits && whole && state.ahead <= AHEAD / 2) {
        state.waits = false;
        reader.screen(grid, theirs);
        give(reader, state, [...modes.values()].join("") + update);
        reader.shown();
      } else if (!state.waits) {
        give(reader, state, update);
        state.waits = state.ahead > AHEAD;
      }
    }
  };
  const took: Took = (part, says) => {
    if (says) return show(part, says);
    for (rest += part; rest;) {
      const begin = rest.indexOf(BEGIN);
      if (begin === 0) {
        const done = rest.indexOf(DONE);
        if (done < 0) return;
        const update = rest.slice(0, done + DONE.length);
        rest = rest.slice(update.length);
        show(update);
        continue;
      }
      const between = begin < 0 ? rest.replace(CUT, "") : rest.slice(0, begin);
      if (!between) return;
      rest = rest.slice(between.length);
      words = (words + between).slice(-1_000);
      if (words.includes(LEFT)) continue;
      keep(between);
      for (const [reader, state] of readers) if (!state.waits) give(reader, state, between);
    }
  };

  /** Settles when it reads what is typed: at its start it would throw it away. No screen comes while a program stops in the middle of an update. */
  let ready = Promise.withResolvers<void>();
  /** Settles with whether herdr let it in, as far as it says so: by a screen, or by its end without one. */
  let letIn = Promise.withResolvers<boolean>();
  const start = (takes: boolean, looks: boolean): Hold => {
    // who waits for the one before looks again
    ready.resolve();
    const { promise, resolve } = ready = Promise.withResolvers();
    void Promise.race([promise, Bun.sleep(READY_MS)]).then(resolve);
    const inside = letIn = Promise.withResolvers();
    void Bun.sleep(LET_IN_MS).then(() => inside.resolve(true));
    rest = words = "";
    modes.clear();
    gone = shows = false;
    theirs = looks;
    const started = theirs ? asked.watch!(grid, takes, took) : asked.hold(grid, takes, took);
    void started.over.then(() => {
      gone = true;
      inside.resolve(false);
      if (moving) return;
      const isTaken = THEIRS.test(words);
      if (isTaken && !theirs && asked.watch) follow(true);
      // nor could it be looked at, unless there is nothing any more to look at
      else if (theirs && !shows) void asked.place().then(() => end("taken"), () => end());
      else end(isTaken ? "taken" : undefined);
    });
    return started;
  };
  const end = (why?: "taken"): void => {
    over = gone = true;
    stop();
    ready.resolve();
    for (const reader of readers.keys()) reader.end(why);
  };
  const resize = (to: Grid): void => {
    grid = to;
    hold.size(to);
  };
  /** All it was typed goes through first, and its last size. It is there for a moment longer where herdr does not answer. */
  const letGo = async (): Promise<void> => {
    // said before its first screen, the size it leaves behind is lost
    if (!gone) await ready.promise;
    if (gone) return;
    if (!theirs && !same(grid, own)) resize(own);
    hold.leave();
    const late = setTimeout(() => hold.kill(), 1_000);
    await hold.over;
    clearTimeout(late);
  };
  /** Whether the last one is over. */
  let gone = false;
  /** Set while there is none: it leaves, herdr gives the pane its own size back, and it comes again in that. */
  let moving: Promise<void> | undefined;
  let hold = start(take, false);

  /** Has the whole screen painted, for those who wait for one and have read what they were sent. */
  const paint = (): void => {
    clearTimeout(again);
    if (over || ![...readers.values()].some(({ waits, ahead }) => waits && ahead <= AHEAD / 2)) return;
    if (!moving) hold.paint();
    again = setTimeout(paint, AGAIN_MS);
  };
  /** Settles once the one that is left is over. */
  let left: Promise<unknown> = Promise.resolve();
  const follow = (looks = false): void => {
    moving ??= (async () => {
      await (left = writing.then(letGo));
      await Bun.sleep(LAID_OUT_MS);
      // asked again at the next look where herdr did not say
      own = await (looks ? asked.size() : asked.own()).then(least, () => { place = ""; return own; });
      if (over) return;
      grid = looks ? own : wanted ?? own;
      for (const state of readers.values()) state.waits = true;
      // herdr's program may be away for a moment, as while it is brought up to date: who looks comes again
      try { hold = start(false, looks); } catch { end(); }
    })().finally(() => { moving = undefined; });
  };
  /** Whether herdr lets somebody in again: only an attach shows it. */
  const isFree = async (): Promise<boolean> => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const one = asked.hold(grid, false, (part, says) => { if (says || part.includes(BEGIN)) resolve(true); }), late = setTimeout(() => one.kill(), LET_IN_MS);
    void one.over.then(() => resolve(false));
    if (await promise) one.leave();
    await one.over;
    clearTimeout(late);
    return promise;
  };
  let looked = 0;
  /** Has the size that the other one gives it, and comes back once that one has left. */
  const seeOther = async (): Promise<void> => {
    const now = await asked.size().then(least, () => own), isOver = (): boolean => over || moving !== undefined || !theirs;
    if (isOver()) return;
    if (!same(now, own)) {
      own = now;
      for (const state of readers.values()) state.waits = true;
      return resize(now);
    }
    if (++looked % LOOKS || !await isFree() || isOver()) return;
    place = await asked.place().catch(() => "");
    if (!isOver()) follow();
  };
  const seePlace = async (): Promise<void> => {
    if (theirs && !moving) return seeOther();
    if (wanted || moving) return;
    const now = await asked.place().catch(() => place);
    if (now === place || wanted || over) return;
    place = now;
    follow();
  };
  /** Settles once herdr has all that was typed; and all that was given to the hold there is, which goes no sooner. */
  let typed: Promise<unknown> = Promise.resolve(), writing: Promise<unknown> = typed;
  let pasting = false;
  /** What is typed, each arrow in it with the text before that. In a paste it is text, also where that comes in several parts. */
  const apart = (typed: string): { text: string; arrow?: string }[] => {
    const all = [];
    let text = "";
    for (const part of typed.split(MARKS)) {
      if (part === PASTES || part === PASTED) pasting = part === PASTES;
      const arrow = pasting ? undefined : ARROWS.get(part);
      if (!arrow) { text += part; continue; }
      all.push({ text, arrow });
      text = "";
    }
    return [...all, { text }];
  };
  /** When the last of it that went into the hold is through. */
  let through = 0;
  const type = async (bytes: Uint8Array): Promise<void> => {
    do {
      await moving;
      await ready.promise;
    } while (moving);
    if (over) throw new Error("herdr's terminal is over");
    const { promise } = letIn, isIn = async (): Promise<void> => { if (!await promise) throw new Error("herdr did not let anybody in to type"); };
    const parts = apart(Buffer.from(bytes).toString("latin1"));
    const done = (async () => {
      for (const { text, arrow } of parts) {
        if (gone) throw new Error("herdr's terminal is over");
        if (text) {
          const typed = Buffer.from(text, "latin1");
          await hold.type(theirs ? typed : pastes(typed));
          if (!REPORTS.test(text)) through = Math.max(through, performance.now() + throughMs(text));
        }
        if (!arrow) continue;
        await isIn();
        await Bun.sleep(Math.max(0, through - performance.now()));
        if (gone) throw new Error("herdr's terminal is over");
        await asked.arrow(arrow);
      }
      await isIn();
    })();
    writing = done.catch(() => {});
    await done;
  };
  let seeing: Promise<void> | undefined;
  // herdr's program may be away for a moment: the next look finds it
  const looking = setInterval(() => { seeing ??= seePlace().catch(() => {}).finally(() => { seeing = undefined; }); }, LOOK_MS);
  const stop = (): void => {
    clearInterval(looking);
    clearTimeout(again);
  };

  return {
    look(reader): Look {
      const state = { waits: true, ahead: 0 };
      readers.set(reader, state);
      if (over) reader.end();
      paint();
      return {
        read(bytes) {
          const behind = state.waits && state.ahead > AHEAD / 2;
          state.ahead -= bytes;
          if (behind) paint();
        },
        leave: () => void readers.delete(reader),
      };
    },
    type(bytes) {
      const done = type(bytes);
      typed = Promise.allSettled([typed, done]).then(() => {});
      return done;
    },
    size(next) {
      wanted = next && least(next);
      const now = wanted ?? own;
      if (over || moving || theirs || same(now, grid)) return;
      for (const state of readers.values()) state.waits = true;
      resize(now);
      paint();
    },
    async giveWay() {
      // also where this one has only just tried whether it is free
      await seeing;
      await moving;
      if (over || moving || theirs || !asked.watch) return false;
      // that one has some seconds to come in
      looked = 0;
      follow(true);
      await left;
      return true;
    },
    async leave() {
      await Promise.race([typed, Bun.sleep(1_000)]);
      over = true;
      stop();
      await moving;
      await letGo();
    },
  };
}
