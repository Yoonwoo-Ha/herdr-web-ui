import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { fc } from "../protocol/property.test-helpers.ts";
import { herdrTerminal, type Took } from "./herdr-terminal.ts";
import type { Runtime } from "./runtime.ts";
import type { Grid } from "./terminal.ts";
import { Terminals } from "./terminals.ts";
import { Turns } from "./turns.ts";

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

/** An update of the screen as herdr 0.9.5 was recorded to write it (`terminal attach`). */
const updateOf = (paints: string): string => `\x1b[?2026h\x1b[?25l\x1b]8;;\x1b\\${paints}\x1b[0m\x1b[1;1H\x1b[?25l\x1b[?2026l`;

/** A letter with the cells that it has in herdr. */
interface Letter { letter: string; cells: number }
/** Every terminal gives these the same: marks above and below a letter take no room. */
const marked: fc.Arbitrary<Letter> = fc.constantFrom("e\u0301", "o\u0323\u0302", "и\u0306", "שָׁ", "لَّ", "ที่", "ໜ້").map((letter) => ({ letter, cells: 1 }));
const sure: fc.Arbitrary<Letter> = fc.oneof(marked, fc.constantFrom({ letter: "é", cells: 1 }, { letter: "\ue0b0", cells: 1 }, { letter: "…", cells: 1 }, { letter: "─", cells: 1 }, { letter: "가", cells: 2 }, { letter: "漢", cells: 2 }, { letter: "Ａ", cells: 2 }, { letter: "น้ำ", cells: 2 }));
/** And these not: herdr 0.9.5 has fewer for some of them than are counted here, and more for others, but no more than the letters and marks that they are made of. */
const doubtful: fc.Arbitrary<Letter> = fc.constantFrom("नि", "स्ते", "त्व्व", "বা", "মি", "ழ்", "தி", "తె", "ഷം", "ക്ഷി", "ក្ម", "မြ", "⚠\ufe0f", "👍🏽", "👨\u200d👩\u200d👧", "🇰🇷", "🇰", "🫩", "\u0d3a", "ꦗ꧀ꦮ", "a\u20e3", "1\ufe0f", "가\u302e").chain((letter) => fc.record({ letter: fc.constant(letter), cells: fc.integer({ min: 1, max: Math.max(2, Array.from(letter).length) }) }));
const plain: fc.Arbitrary<Letter> = fc.constantFrom("a", " ", "~").map((letter) => ({ letter, cells: 1 })), letters = fc.array(fc.oneof({ weight: 4, arbitrary: plain }, { weight: 2, arbitrary: sure }, { weight: 3, arbitrary: doubtful }), { maxLength: 30 });

/** What herdr writes for a wide letter that it cannot draw, as "न्दी". */
const LEFT_OUT = "  ";

/** An update that paints these rows whole at that width: it says where it is at the beginning of each, and behind each letter that is none of the plain ones. `drawn`: how wide the screen was as the program wrote them. One that its edge cuts through since then is painted whole. */
function painted(rows: readonly (readonly Letter[])[], columns: number, drawn = columns): string {
  return updateOf(rows.map((letters, row) => {
    let text = `\x1b[${row + 1};1H\x1b[0;39;49m`, column = 1;
    for (const { letter, cells } of letters) {
      if (column > columns || column + cells > drawn + 1) break;
      column += cells;
      text += (letter > "~" || letter === LEFT_OUT) && column <= columns ? `${letter}\x1b[${row + 1};${column}H` : letter;
    }
    return text + " ".repeat(Math.max(0, columns + 1 - column));
  }).join(""));
}

it("gives whoever comes the whole screen, whatever letters stand on it and however many cells herdr gives them, and none that was painted for another size or not whole (#2324)", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 8, max: 40 }), fc.array(letters, { minLength: 2, maxLength: 5 }), fc.constantFrom("whole", "whole", "narrower", "wider", "a row less", "a row more", "a piece is missing", "its last cell is missing", "its last cell is there"), fc.oneof(marked, plain), fc.integer({ min: 1, max: 3 }), async (columns, above, is, { letter }, by) => {
    // one row of plain letters says how wide it was painted
    const rows = [...above, [{ letter: "a", cells: 1 }]], grid: Grid = { columns: columns + (is === "narrower" ? by : is === "wider" ? -by : 0), rows: rows.length + (is === "a row less" ? 1 : is === "a row more" ? -1 : 0) };
    let took: Took | undefined, screens = 0, text = "";
    const terminal = await herdrTerminal({
      size: async () => grid, own: async () => grid, place: async () => "", screen: async () => "", arrow: async () => {},
      hold: (_, __, to) => { took = to; return { over: Promise.resolve(), type() {}, size() {}, paint() {}, leave() {}, kill() {} }; },
    }, null, false);
    const look = terminal.look({ screen: () => { screens++; }, print: (bytes) => { text += Buffer.from(bytes).toString(); }, shown() {}, end() {} }, 0);
    const update = painted(rows, columns), last = `\x1b[${rows.length};1H\x1b[0;39;49ma`, before = columns - (is === "its last cell is there" ? 1 : 2);
    // that row ends with this letter, and what did not change behind it is not painted
    const sent = is === "a piece is missing" ? update.replace(`${last} `, `${last}\x1b[${rows.length};3H`) : is.startsWith("its last cell") ? update.replace(last + " ".repeat(columns - 1), () => last + " ".repeat(before - 1) + letter) : update;
    took!(Buffer.from(sent).toString("latin1"));
    look.leave();
    expect([is, screens, text]).toEqual(["whole", "its last cell is there"].includes(is) ? [is, 1, sent] : [is, 0, ""]);
  }), { examples: [[20, [[{ letter: "हि", cells: 2 }, { letter: "न्दी", cells: 2 }], []], "whole", { letter: "a", cells: 1 }, 1], [20, [[], []], "its last cell is missing", { letter: "e\u0301", cells: 1 }, 1]] });
});

const wide: fc.Arbitrary<Letter> = fc.constantFrom("가", "글".normalize("NFD"), "漢", "Ａ", "👍", "🇰🇷", "नि", LEFT_OUT).map((letter) => ({ letter, cells: 2 }));

it("shows a terminal again as its window gets narrower, also where the edge cuts through a letter and the program draws nothing new for it (#2324)", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 8, max: 40 }), fc.integer({ min: 1, max: 3 }), fc.array(fc.array(fc.oneof({ weight: 6, arbitrary: wide }, { weight: 1, arbitrary: plain }), { maxLength: 24 }), { minLength: 2, maxLength: 5 }), fc.boolean(), async (columns, less, drawn, windows) => {
    // where one that is cut may be blanks another row has to say how wide the screen is
    const rows = drawn.flat().some(({ letter }) => letter === LEFT_OUT) ? [...drawn, [{ letter: "a", cells: 1 }]] : drawn;
    const before: Grid = { columns, rows: rows.length }, after: Grid = { columns: columns - less, rows: rows.length }, seen: [Grid, string][] = [];
    let now = before, took: Took = () => {};
    const paint = (): void => { const update = Buffer.from(painted(rows, now.columns, columns)).toString("latin1"); if (windows) took(update, { ...now, whole: true }); else took(update); };
    const terminal = await herdrTerminal({
      size: async () => before, own: async () => before, place: async () => "", screen: async () => "", arrow: async () => {},
      hold: (_, __, to) => { took = to; return { over: new Promise(() => {}), type() {}, size: (grid) => { now = grid; }, paint, leave() {}, kill() {} }; },
    }, null, false);
    const look = terminal.look({ screen: (grid) => { seen.push([grid, ""]); }, print: (bytes) => { seen.at(-1)![1] += Buffer.from(bytes).toString(); }, shown() {}, end() {} }, 0);
    terminal.size(after);
    look.leave();
    expect(seen).toEqual([before, after].map((grid) => [grid, painted(rows, grid.columns, columns)]));
  }), { examples: [
    // as herdr 0.9.5 was recorded with a program that drew 24 columns, in a window that has 23 since
    [24, 1, ["가", "漢", "👍", "नि", "글".normalize("NFD")].map((letter) => Array.from({ length: 12 }, () => ({ letter, cells: 2 }))), false],
    [24, 1, [[...Array.from({ length: 11 }, () => ({ letter: "가", cells: 2 })), { letter: LEFT_OUT, cells: 2 }], []], false],
  ] });
});

type Rgb = readonly [number, number, number];
/** Two colours: that of the letters, and that behind them. */
type Pair = readonly [Rgb, Rgb];
/** How a program has a cell drawn: in its own colours, or in those of the terminal (null), and maybe in reverse. `how`: bold and the like, as they are written. */
interface Style { how: string; ink: Rgb | null; back: Rgb | null; reverse: boolean }
/** Behind a wide letter stands one that is empty. `isTurned`: there were the very same colours before, for something else: then no paint tells of it. */
interface Cell { letter: string; style: Style; isTurned?: boolean }
/** Letters in one style, with others before or behind them. */
interface Piece { letters: readonly string[]; style: Style }

const SMALL: Grid = { columns: 16, rows: 5 }, LARGE: Grid = { columns: 30, rows: 8 }, PLAIN: Style = { how: "", ink: null, back: null, reverse: false }, REVERSE: Style = { ...PLAIN, reverse: true }, BLANK: Cell = { letter: " ", style: PLAIN };
const BLACK: Rgb = [0, 0, 0], WHITE: Rgb = [255, 255, 255];
/** A letter that has two cells in herdr, and is counted as one here. */
const HINDI = "नि", isWide = (letter: string): boolean => letter === "가" || letter === HINDI;
const isPlain = ({ ink, back }: Style): boolean => !ink && !back, same = (one: Style, other: Style): boolean => one.reverse === other.reverse && String(one.ink) === String(other.ink) && String(one.back) === String(other.back), isBlank = ({ letter, style }: Cell): boolean => letter === " " && isPlain(style) && !style.reverse && !style.how;

/** herdr's terminal and the program in it, with the bytes that herdr 0.9.5 was recorded to write for each (`terminal attach`, and `pane.read` with its styles). */
class Pane {
  grid = SMALL;
  cells: Cell[][] = [];
  /** What a window of herdr last told of its own colours: herdr has no other ones for what is in reverse. */
  window: Pair = [WHITE, BLACK];
  /** The colours that the program set for all of its screen (OSC 10 and 11). */
  whole: Pair | null = null;
  took: Took | undefined;
  #last: readonly [row: number, from: number, to: number] = [0, 0, 1];
  /** The colours that were written for what is in reverse and was told to be, and those of a program's own, or for its whole screen. */
  readonly reverses = new Set<string>();
  readonly owns = new Set<string>();

  /** `windows`: as it hands an update on there. `late`: what has changed is painted so much later, while it answers how it stands. */
  constructor(private readonly windows: boolean, private readonly late: number) { this.turn(SMALL); }
  /** What has no room any more is gone. */
  turn(grid: Grid): void {
    this.cells = Array.from({ length: grid.rows }, (_, row) => Array.from({ length: grid.columns }, (_, column) => this.cells[row]?.[column] ?? BLANK).map((cell, at, all) => at === all.length - 1 && isWide(cell.letter) ? BLANK : cell));
    this.grid = grid;
    this.paint();
  }
  write(row: number, column: number, pieces: readonly Piece[]): void {
    const cells = this.cells[row]!, fits = pieces.flatMap(({ letters, style }) => letters.flatMap((letter) => (isWide(letter) ? [letter, ""] : [letter]).map((letter) => ({ letter, style })))).slice(0, this.grid.columns - column);
    if (isWide(fits.at(-1)!.letter)) fits.pop();
    if (fits.length === 0) return;
    let [from, to] = [column, column + fits.length];
    this.#last = [row, from, from + pieces[0]!.letters.length];
    cells.splice(from, fits.length, ...fits.map((cell, at) => this.#over(cells[from + at]!, cell)));
    // of a wide letter that is cut nothing is left
    if (from > 0 && isWide(cells[from - 1]!.letter) && cells[from]!.letter !== "") cells[--from] = BLANK;
    if (cells[to]?.letter === "") cells[to++] = BLANK;
    this.#paint([[row, from, to]]);
  }
  #over(before: Cell, cell: Cell): Cell { return { ...cell, isTurned: this.coloursOf(before.style) === this.coloursOf(cell.style) && (before.isTurned === true || !same(before.style, cell.style)) }; }
  /** What was written last is drawn in another way, as the row of a menu that is chosen. */
  turnTo(style: Style): void {
    const [row, from, to] = this.#last, cells = this.cells[row]!;
    for (let at = from; at < Math.min(to, cells.length); at++) cells[at] = this.#over(cells[at]!, { letter: cells[at]!.letter, style });
    this.#paint([[row, from, Math.min(to, cells.length)]]);
  }
  recolours(colours: { window: Pair } | { whole: Pair | null }): void {
    const before = this.cells.map((cells) => cells.map(({ style }) => this.coloursOf(style)));
    Object.assign(this, colours);
    this.cells = this.cells.map((cells, row) => cells.map((cell, column) => ({ ...cell, isTurned: before[row]![column] === this.coloursOf(cell.style) && cell.isTurned === true })));
    this.paint();
  }
  /** From that row on each cell in two colours of its own. */
  picture(from: number): void {
    for (const [row, cells] of this.cells.entries()) if (row >= from) for (const column of cells.keys()) cells[column] = { letter: "▄", style: { ...PLAIN, ink: [row, column, 1], back: [column, row, 2] } };
    this.paint();
  }
  paint(): void { this.#paint(this.cells.map((_, row) => [row, 0, this.grid.columns]), true); }

  /** With the colours put in for what is in reverse, or among a program's own ones for the whole screen. */
  written({ how, ink, back, reverse }: Style): string {
    const [letters, behind] = this.whole ?? this.window, rgb = (kind: 38 | 48, colour: Rgb | null): string => colour ? `${kind};2;${colour.join(";")}` : `${kind + 1}`;
    const [front, under] = reverse ? [back ?? behind, ink ?? letters] : [ink ?? this.whole?.[0] ?? null, back ?? this.whole?.[1] ?? null];
    return `0;${how}${rgb(38, front)};${rgb(48, under)}`;
  }
  /** The two colours alone. */
  coloursOf(style: Style): string { return this.written({ ...style, how: "" }); }
  #paint(runs: readonly (readonly [row: number, from: number, to: number])[], whole = false): void {
    let before = "";
    const all = runs.map(([row, from, to]) => `\x1b[${row + 1};${from + 1}H${this.cells[row]!.slice(from, to).map(({ letter, style }, at) => {
      if (!letter) return "";
      if (!style.reverse || !isPlain(style) || this.whole) this.owns.add(this.coloursOf(style));
      const own = this.written(style), next = from + at + (isWide(letter) ? 2 : 1);
      // behind a letter that is none of the plain ones it says once more where it is
      return `${own === before ? "" : `\x1b[${before = own}m`}${letter}${letter > "~" && next < to ? `\x1b[${row + 1};${next + 1}H` : ""}`;
    }).join("")}`).join("");
    const update = Buffer.from(updateOf(all)).toString("latin1");
    const says = this.windows ? { ...this.grid, whole } : undefined;
    setTimeout(() => { this.took?.(says ? update : `${update}\x1b[1;1H\x1b[?25l`, says); }, this.late);
  }
  /** What the answer of herdr is good for: the blanks behind the last letter of a row are none of it, nor is what stands behind a letter that may have other cells here. And for what has turned it is asked only with something else. */
  get tells(): Cell[] { return this.cells.flatMap((row) => { const end = row.findIndex(({ letter }) => letter === HINDI); return row.slice(0, end < 0 ? row.findLastIndex((cell) => !isBlank(cell)) + 1 : end); }).filter(({ isTurned }) => !isTurned); }
  get tellsReverse(): boolean { return this.tells.some(({ style }) => style.reverse && isPlain(style)); }
  read(): string {
    if (this.cells.flat().some(({ style }) => style.reverse && isPlain(style))) this.reverses.add(this.coloursOf(REVERSE));
    return this.cells.map((row) => row.slice(0, row.findLastIndex((cell) => !isBlank(cell)) + 1).map(({ letter, style: { how, ink, back, reverse } }) => letter && `\x1b[0m${how && `\x1b[${how.slice(0, -1)}m`}${reverse ? "\x1b[7m" : ""}${ink ? `\x1b[38;2;${ink.join(";")}m` : ""}${back ? `\x1b[48;2;${back.join(";")}m` : ""}${letter}`).join("")).join("\n");
  }
}

/** A place, a style, what else is no letter, and a letter. */
const PARTS = new RegExp(`${"\x1b"}\\[(\\d+);(\\d+)H|${"\x1b"}\\[([\\d;:]*)m|${"\x1b"}\\][^${"\x1b"}]*${"\x1b"}\\\\|${"\x1b"}\\[[<=>?]?[\\d;]*[ $]?[@-~]|([^${"\x1b"}]\\p{M}*)`, "gu");
/** What stands on the screen of somebody who looks: by its place each letter, with the style that was written last before it. */
class Shown {
  readonly #cells = new Map<string, string>();
  #row = 1; #column = 1; #style = "";
  /** A whole new screen begins. */
  clear(): void { this.#cells.clear(); }
  print(bytes: Uint8Array): void {
    for (const [, row, column, style, letter] of Buffer.from(bytes).toString().matchAll(PARTS)) {
      if (row) [this.#row, this.#column] = [Number(row), Number(column)];
      else if (style !== undefined) this.#style = style;
      else if (letter) this.#cells.set(`${this.#row};${this.#column++}`, `${letter} ${this.#style}`);
    }
  }
  at(row: number, column: number): string | undefined { return this.#cells.get(`${row + 1};${column + 1}`); }
}

const row = fc.nat({ max: SMALL.rows - 1 }), column = fc.nat({ max: SMALL.columns - 1 }), byte = fc.nat({ max: 255 }), rgb: fc.Arbitrary<Rgb> = fc.tuple(byte, byte, byte);
const words = fc.constantFrom<readonly string[]>(["x"], [" "], ["a", "b"], ["t", "i", "t", "l", "e"], ["❯", " "], ["é"], ["-", " ", "4", "5", " ", "%"], ["가", "가"], ["가", " "], ["\ue0b0"], [HINDI, "x"]);
/** Colours that a window may have, and a program as well. */
const known = fc.constantFrom<Rgb>(BLACK, WHITE, [30, 30, 46], [205, 214, 244]), colour = fc.oneof(known, rgb), isPair = ([one, other]: Pair): boolean => String(one) !== String(other);
const how = fc.constantFrom("", "", "1;", "2;3;", "4:3;", "1;2;3;4;5;9;"), inReverse = how.map((how): Style => ({ ...REVERSE, how }));
/** The last ones are the very colours of what is in reverse, or of half of it. */
const style: fc.Arbitrary<Style> = fc.oneof({ weight: 4, arbitrary: inReverse }, { weight: 2, arbitrary: fc.constant(PLAIN) }, { weight: 2, arbitrary: fc.record({ how, ink: fc.option(colour), back: fc.option(colour), reverse: fc.boolean() }) }, { weight: 1, arbitrary: fc.constantFrom<Style>({ ...PLAIN, ink: BLACK, back: WHITE }, { ...PLAIN, ink: WHITE, reverse: true }) });
const pieces: fc.Arbitrary<readonly Piece[]> = fc.array(fc.record({ letters: words, style }), { minLength: 1, maxLength: 3 }), pairs = fc.oneof(fc.tuple(known, known), fc.tuple(rgb, rgb)).filter(isPair);
type Does = { writes: readonly Piece[]; row: number; column: number } | { turns: Style } | { picture: number } | { /** A number that is written there each so many milliseconds, for a while. */ counts: number; row: number; column: number; style: Style } | { window: Pair } | { whole: Pair | null } | "somebody comes" | "it is turned";
const does: fc.Arbitrary<Does> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ writes: pieces, row, column }) }, { weight: 3, arbitrary: fc.record({ turns: style }) }, { weight: 1, arbitrary: fc.record({ picture: row }) }, { weight: 1, arbitrary: fc.record({ counts: fc.constantFrom(20, 50, 250), row, column, style: fc.oneof(fc.constant(PLAIN), inReverse) }) },
  { weight: 1, arbitrary: fc.record({ window: fc.tuple(known, known).filter(isPair) }) }, { weight: 1, arbitrary: fc.record({ whole: fc.option(pairs, { freq: 2 }) }) }, { weight: 2, arbitrary: fc.constantFrom("somebody comes" as const, "it is turned" as const) },
);

it("draws what is in reverse in the colours of who looks again, wherever it stands and whatever changes around it, and a program's own colours as they are (#5140, #7942)", async () => {
  const sleep = spyOn(Bun, "sleep").mockImplementation((ms) => new Promise((resolve) => { setTimeout(resolve, Number(ms)); })), clock = spyOn(performance, "now").mockImplementation(() => Date.now());
  const waits = async (ms: number): Promise<void> => { for (let left = ms; left > 0; left -= 10) { jest.advanceTimersByTime(Math.min(left, 10)); for (let turn = 0; turn < 12; turn++) await Promise.resolve(); } };
  try {
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ does, after: fc.constantFrom(0, 30, 70, 400, 1_200, 11_000) }), { minLength: 1, maxLength: 7 }), fc.boolean(), fc.integer({ min: 1, max: 4_000 }), fc.integer({ min: 0, max: 40 }), async (steps, windows, cut, late) => {
      const pane = new Pane(windows, late), hold = { over: new Promise(() => {}), type() {}, size: (grid: Grid) => { pane.turn(grid); }, paint: () => { pane.paint(); }, leave() {}, kill() {} };
      const open = (wanted: Grid | null, take: boolean) => herdrTerminal({
        size: async () => SMALL, own: async () => SMALL, place: async () => "", arrow: async () => {},
        screen: async () => { await Bun.sleep(4); const text = pane.read(); await Bun.sleep(4); return text; },
        hold: (_, __, took) => { pane.took = (part, says) => { if (says) return took(part, says); for (let at = 0; at < part.length; at += cut) took(part.slice(at, at + cut)); }; return hold; },
      }, wanted, take);
      const terminals = new Terminals({ kind: "herdr", watched: async () => false, read: async () => ({ panes: [{ id: "p" }] }), open: (_: string, wanted: Grid | null, take: boolean) => open(wanted, take) } as unknown as Runtime, new Turns());
      const all: { shown: Shown; turns: (grid: Grid) => void; close: () => void }[] = [];
      let grid = SMALL;
      const comes = (): void => {
        const shown = new Shown(), wired = terminals.connect("p", new URLSearchParams({ viewer: `viewer ${all.length}`, columns: String(grid.columns), rows: String(grid.rows), fit: "always" }), true)!;
        let frames = 0, wish = 0;
        wired.bind({ send(said) { if (typeof said !== "string") shown.print(said); else if (said.includes('"screen"')) shown.clear(); else if (!said.includes('"shown"')) return; wired.message(JSON.stringify({ type: "seen", frames: ++frames })); }, close() {} });
        all.push({ shown, turns: (grid) => { wired.message(JSON.stringify({ type: "size", ...grid, wish: ++wish })); }, close: () => { wired.close(1000); } });
      };
      /** Nothing is counted on while the screens are compared, and all of it is painted by then. */
      let rests = false;
      const atRest = async (compares: () => void): Promise<void> => { rests = true; await waits(60); compares(); rests = false; };
      /** At no time is a program's own cell in reverse, but in colours that reverse was told to have. */
      const keepsOwn = (): void => {
        for (const [row, cells] of pane.cells.entries()) for (const [column, { letter, style }] of cells.entries()) if (letter && !(style.reverse && isPlain(style)) && !pane.reverses.has(pane.coloursOf(style))) for (const { shown } of all) expect({ row, column, is: shown.at(row, column) }).not.toEqual({ row, column, is: `${letter} 0;${style.how}7` });
      };
      /** `isSoon`: only what is in reverse in colours that nothing else has had. */
      const looks = (isSoon: boolean): void => {
        const { tellsReverse } = pane, tellsWhole = pane.tells.some(({ style }) => !style.reverse && isPlain(style));
        for (const [row, cells] of pane.cells.entries()) for (const [column, { letter, style }] of cells.entries()) {
          const own = `${letter} ${pane.written(style)}`, back = `${letter} 0;${style.how}7`, isIt = style.reverse && isPlain(style), colours = pane.coloursOf(style);
          if (!letter || (isSoon && (!isIt || !tellsReverse || pane.whole || pane.owns.has(colours)))) continue;
          // among colours that the program set for the whole screen it is right as it comes
          const wanted = isIt && !pane.whole ? back : own;
          // nothing tells what is in reverse from a program's own colours that are the very same two, nor what no answer tells
          const either = isIt && !pane.whole ? !tellsReverse : pane.reverses.has(colours) && !(isIt && tellsWhole);
          for (const { shown } of all) { const is = shown.at(row, column); expect({ row, column, is: either && is === (wanted === back ? own : back) ? wanted : is }).toEqual({ row, column, is: wanted }); }
        }
      };
      try {
        comes();
        await waits(400);
        for (const { does, after } of steps) {
          if (does === "somebody comes") comes();
          else if (does === "it is turned") all[0]!.turns(grid = grid === SMALL ? LARGE : SMALL);
          else if ("writes" in does) pane.write(does.row, does.column, does.writes);
          else if ("turns" in does) pane.turnTo(does.turns);
          else if ("picture" in does) pane.picture(does.picture);
          else if ("counts" in does) { let n = 0; const ticks = setInterval(() => { if (rests) return; pane.write(does.row, does.column, [{ letters: Array.from(String(n++)), style: does.style }]); if (n * does.counts > 14_000) clearInterval(ticks); }, does.counts); }
          else pane.recolours(does);
          await waits(after);
          if (after >= 70) await atRest(keepsOwn);
        }
        // herdr is asked once a second for what it can tell
        await waits(60);
        const { tellsReverse } = pane;
        await waits(1_500);
        if (tellsReverse) await atRest(() => { looks(true); });
        // and of a pair that is known again after ten
        await waits(12_000);
        await atRest(() => { looks(false); });
      } finally { for (const { close } of all) close(); terminals.stop(); jest.clearAllTimers(); }
    }), { numRuns: 100, examples: [
      // the cursor of Claude Code, which it draws itself
      [[{ does: { writes: [{ letters: ["❯", " "], style: PLAIN }, { letters: [" "], style: REVERSE }], row: 3, column: 0 }, after: 400 }], false, 4_000, 0],
      // below a program's own black on white, which was there before
      [[{ does: { writes: [{ letters: ["o", "w", "n"], style: { ...PLAIN, ink: BLACK, back: WHITE } }], row: 0, column: 0 }, after: 400 }, { does: { writes: [{ letters: ["x"], style: REVERSE }], row: 1, column: 2 }, after: 0 }], false, 4_000, 0],
      // above a picture, and beside a number that changes all the while
      [[{ does: { writes: [{ letters: ["x"], style: REVERSE }], row: 0, column: 0 }, after: 0 }, { does: { picture: 1 }, after: 0 }], false, 4_000, 0],
      [[{ does: { counts: 20, row: 0, column: 4, style: PLAIN }, after: 70 }, { does: { writes: [{ letters: ["x"], style: REVERSE }], row: 0, column: 0 }, after: 0 }], true, 4_000, 0],
      // it is such a number itself: whenever herdr answers it has been painted again
      [[{ does: { counts: 20, row: 2, column: 4, style: REVERSE }, after: 0 }], false, 4_000, 0],
      // it turns from a program's own colours into reverse while herdr is asked, and stands behind a letter that is painted over
      [[{ does: { writes: [{ letters: ["a", "b"], style: { ...PLAIN, ink: [1, 2, 3], back: [4, 5, 6] } }, { letters: ["a", "b"], style: { ...PLAIN, ink: [1, 2, 3], back: [4, 5, 6] } }], row: 0, column: 0 }, after: 30 }, { does: { turns: REVERSE }, after: 70 }], false, 4_000, 40],
      [[{ does: { writes: [{ letters: [HINDI], style: PLAIN }, { letters: ["x"], style: REVERSE }], row: 0, column: 0 }, after: 400 }, { does: { writes: [{ letters: ["a", "b"], style: PLAIN }], row: 0, column: 0 }, after: 0 }], false, 4_000, 0],
      // its colours are known as a program's own, and the letter that stood before it is painted over ten seconds later
      [[{ does: { writes: [{ letters: ["x"], style: { ...PLAIN, ink: BLACK, back: WHITE } }, { letters: [HINDI, "x"], style: REVERSE }], row: 2, column: 3 }, after: 11_000 }, { does: { writes: [{ letters: ["x"], style: PLAIN }, { letters: ["a", "b"], style: REVERSE }], row: 2, column: 2 }, after: 0 }, { does: { counts: 20, row: 0, column: 0, style: PLAIN }, after: 0 }], false, 4_000, 0],
      // colours for the whole screen that are those of herdr's window, which a larger screen had, and which were taken back
      [[{ does: "it is turned", after: 0 }, { does: { whole: [WHITE, BLACK] }, after: 0 }, { does: { writes: [{ letters: ["a", "b"], style: PLAIN }], row: 1, column: 15 }, after: 1_200 }, { does: "it is turned", after: 0 }, { does: { whole: null }, after: 1_200 }, { does: { writes: [{ letters: ["x"], style: REVERSE }], row: 0, column: 0 }, after: 0 }], false, 4_000, 0],
    ] });
  } finally { sleep.mockRestore(); clock.mockRestore(); }
}, 60_000);
