import type { Cell, TerminalView } from "../../../../packages/terminal/index.ts";
import { type Lines, Lined } from "../../../../packages/wire/old-lines.ts";
import { within } from "../outbox.ts";
import { fetch } from "../way.ts";

/** A line over or under the screen comes so soon after the last one, and more at once the further off the mouse is. */
const STEP_MS = 60, MOST = 8;
/** A copy waits no longer for the PC. */
const PATIENCE_MS = 5_000;
/** So long after a step its lines may come, with which the engine takes the mark away. */
const COMES_MS = 1_000;

interface Mark {
  /** Where it began, and where the mouse is: each on the screen as it was then, and is now. */
  from: Cell; at: Cell;
  /** The first row that showed when it began, as the runtime counts them from its oldest line on; null until that is known. */
  base: number | null;
  /** The first row that shows now, with so many over the newest screen and so many further down. */
  top: number; above: number; behind: number;
  columns: number;
  /** The lines went on under it, so that not all of it shows. */
  moved: boolean;
  /** The runtime has let go of its oldest lines meanwhile, or breaks them elsewhere: its rows are others now. */
  lost: boolean;
  /** So many lines at once the mouse asks for by being over the edge, and by its wheel. */
  edge: number; turned: number;
  /** When the PC told of its last step. */
  went: number;
  /** Whatever takes it away from now on is meant to. */
  left: boolean;
  /** What stood in each cell of the screen when it began. */
  readonly cells: readonly (readonly string[])[];
  /** All of it, as it was copied. */
  text: string | null;
}

/** The mark that was let go of just now. */
export interface Ended {
  /** What the PC has of it, with the column it begins in; null where that does not come, or may be something else than was marked. */
  text: Promise<{ text: string; col: number } | null>;
  /** Not all of it shows. */
  moved: () => boolean;
  /** `text` is all of it, as it was copied: for as long as it stands there as it was left. */
  keep: (text: string) => void;
}

/**
 * A mark of the mouse that is longer than the screen, where the runtime keeps the old lines: over the edge it moves them,
 * for everybody who looks, and the text comes from it, as only the screen is known here.
 */
export class LongMark {
  #mark: Mark | null = null;
  #held = false;
  /** The lines go on, until that is done. */
  #going: Promise<void> | null = null;
  readonly #over = new AbortController();
  #drawn = "";

  /** `behind`: so many lines are further down than what the runtime shows now. */
  constructor(host: HTMLElement, private readonly view: TerminalView, private readonly url: string, private readonly may: (event: MouseEvent) => boolean, private readonly behind: (lines: number) => void, private readonly moved?: () => void) {
    const how = { capture: true, signal: this.#over.signal };
    host.addEventListener("mousedown", this.#press, how);
    host.addEventListener("wheel", this.#wheel, { ...how, passive: false });
    window.addEventListener("mousemove", this.#move, how);
    window.addEventListener("mouseup", ({ button }) => { if (button === 0) this.#held = false; }, how);
    // it hears of every field that is left, too
    window.addEventListener("blur", ({ target }) => { if (target === window) this.#held = false; }, how);
    // with Ctrl+C an ordinary one goes, once it is copied
    host.addEventListener("copy", () => this.drop(), how);
  }
  /** A step that is on its way moves the lines all the same, and what is still read of the mark has to know of it. */
  close(): void { this.#held = false; this.#over.abort(); }

  /** Whether not all of what is marked shows, or that is just coming. */
  get longer(): boolean { return this.#mark !== null && (this.#mark.moved ? this.#stands : this.#going !== null); }
  /** All of it as it was copied, for as long as it stands there as it was left; null where that is not known, and "" with nothing of that kind. */
  get text(): string | null { const mark = this.#mark; return mark?.moved && this.#stands ? mark.text : ""; }
  get #stands(): boolean { return JSON.stringify(this.view.range) === this.#drawn; }
  /** It goes on, with the button. */
  get held(): boolean { return this.#held && this.longer; }
  /** Something is drawn: the lines of its last step may have come only now. */
  drawn(): void {
    const mark = this.#mark;
    if (mark?.moved && !this.#over.signal.aborted && !this.view.range && (this.#held || performance.now() - mark.went < COMES_MS)) this.#show(mark);
  }
  /** Somebody typed, copied or went elsewhere: that takes it away as any other, and what is still on its way does not bring it back. */
  drop(): void { if (!this.#held && this.#mark) this.#mark.left = true; }

  /** Also a box that closes meanwhile gets it: who goes to another pane goes there to paste. */
  end(): Ended {
    const mark = this.#mark!;
    return { text: this.#read(mark, within(PATIENCE_MS)), moved: () => mark.moved, keep: (text) => { mark.text = text; } };
  }
  async #read(mark: Mark, signal: AbortSignal): Promise<{ text: string; col: number } | null> {
    // a step that was on its way still moves the lines under the mouse
    await Promise.race([this.#going, new Promise((done) => { signal.addEventListener("abort", done); })]);
    for (let again = false; mark.base !== null && !mark.lost; again = true) {
      const [start, end] = endsOf(mark), { top, behind } = mark, said = await this.#ask({ read: { start, end } }, signal);
      if (!said?.text || !this.#hears(mark, said)) return null;
      if (mark.top === top) {
        const text = tidied(mark, end.row === mark.base + mark.from.row && end.col === mark.from.col, said.text);
        return text === null ? null : { text, col: start.col };
      }
      // a program that prints has put other lines there since the last step. Whoever else moved them did it nobody knows when
      if (again || behind > 0 || said.behind > 0) return null;
      if (this.#mark === mark) this.#show(mark);
    }
    return null;
  }

  #press = (event: MouseEvent): void => {
    if (event.button !== 0 || !event.isTrusted || !this.may(event)) return;
    const at = this.view.cellAt(event), mark: Mark = this.#mark = { from: at, at, base: null, top: 0, above: 0, behind: 0, columns: this.view.columns, moved: false, lost: false, edge: 0, turned: 0, went: 0, left: false, cells: this.view.cells(), text: null };
    this.#held = true;
    void this.#ask({}).then((said) => {
      if (said && this.#hears(mark, said)) mark.base = mark.top;
      // what the PC has not told, or has not kept, is marked as anything else
      if (this.#mark !== mark) return;
      if (mark.base === null || mark.above === 0) this.#mark = null; else this.#go();
    });
  };

  #move = (event: MouseEvent): void => {
    // let go of where this page did not hear of it
    if (!(event.buttons & 1)) this.#held = false;
    const mark = this.#mark;
    if (!mark || !this.#held) return;
    const { top, bottom, row } = this.view.place, cell = this.view.cellAt(event);
    const beyond = event.clientY < top ? event.clientY - top : event.clientY >= bottom ? event.clientY - bottom + 1 : 0;
    mark.edge = Math.sign(beyond) * Math.min(MOST, Math.ceil(Math.abs(beyond) / row));
    // over the edge all of the row belongs to it
    mark.at = { row: cell.row, col: !mark.edge ? cell.col : mark.edge < 0 ? 0 : this.view.columns - 1 };
    if (mark.moved) {
      // the engine would mark it from where it began on the screen, which shows something else by now
      event.stopPropagation();
      this.#show(mark);
    }
    this.#go();
  };

  #wheel = (event: WheelEvent): void => {
    const mark = this.#mark;
    if (!mark || !this.#held) return;
    event.preventDefault();
    event.stopPropagation();
    mark.turned += event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY : event.deltaY / this.view.place.row;
    this.#go();
  };

  #go(): void { this.#going ??= this.#goes().finally(() => { this.#going = null; }); }
  async #goes(): Promise<void> {
    for (let mark; (mark = this.#mark) && this.#held && mark.base !== null && !mark.lost;) {
      const began = performance.now(), lines = Math.trunc(mark.turned) || mark.edge;
      mark.turned %= 1;
      if (!lines || (!await this.#scroll(mark, lines) && this.#mark === mark) || !this.#held) return;
      await new Promise((done) => setTimeout(done, Math.max(0, STEP_MS - (performance.now() - began))));
    }
  }

  /** false at the end of the lines, and where the PC does not answer. */
  async #scroll(mark: Mark, lines: number): Promise<boolean> {
    if (lines < 0 ? mark.top === 0 : mark.behind === 0) return false;
    const { top } = mark;
    if (!mark.moved) {
      // it began where the engine says, which knows the half of a letter, and the word of a second press.
      // It hears of the mouse only after this page has
      await new Promise((done) => setTimeout(done));
      if (this.#mark !== mark || this.#over.signal.aborted) return false;
      const drawn = this.view.range;
      if (drawn) mark.from = isBefore(mark.at, mark.from) || (lines < 0 && !isBefore(mark.from, mark.at)) ? drawn.end : drawn.start;
    }
    const said = await this.#ask({ by: lines }, within(PATIENCE_MS));
    if (!said) return false;
    const was = mark.moved, closed = this.#over.signal.aborted;
    mark.went = performance.now();
    if (!closed) this.behind(said.behind);
    if (!this.#hears(mark, said) || mark.top !== top) mark.moved = true;
    if (mark.moved && this.#mark === mark && !closed) {
      if (!was) this.moved?.();
      this.#show(mark);
    }
    return true;
  }

  /** Takes what the runtime says of its lines; false once its rows are others than those the mark is told by. */
  #hears(mark: Mark, { above, behind }: Lined): boolean {
    mark.lost ||= above < mark.above || this.view.columns !== mark.columns;
    if (!mark.lost) Object.assign(mark, { above, behind, top: above - behind });
    return !mark.lost;
  }

  /** Marks the part that shows. */
  #show(mark: Mark): void {
    if (mark.lost || mark.left) return;
    const [start, end] = endsOf(mark), { top } = mark, last = this.view.rows - 1;
    this.view.mark({
      start: start.row < top ? { row: 0, col: 0 } : { row: start.row - top, col: start.col },
      end: end.row > top + last ? { row: last, col: this.view.columns - 1 } : { row: end.row - top, col: end.col },
    });
    this.#drawn = JSON.stringify(this.view.range);
  }

  #ask(asked: Lines, signal = within(PATIENCE_MS, this.#over.signal)): Promise<Lined | null> { return askLines(this.url, asked, signal); }
}

/** null where the PC does not answer. */
export async function askLines(url: string, asked: Lines, signal: AbortSignal): Promise<Lined | null> {
  try {
    const answer = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(asked), signal });
    return answer.ok ? Lined.parse(await answer.json()) : null;
  } catch { return null; }
}

const isBefore = (one: Cell, other: Cell): boolean => one.row < other.row || (one.row === other.row && one.col < other.col);
/** Both ends in the rows of the runtime, the first one first. The mouse always shows, and so does a part of what is between. */
function endsOf({ from, at, base, top }: Mark): [Cell, Cell] {
  const began = { row: base! + from.row, col: from.col }, now = { row: top + at.row, col: at.col };
  return isBefore(now, began) ? [now, began] : [began, now];
}

/** So many letters around the place where it began have to be the same. */
const SAME = 80;
/**
 * The runtime counts its rows from the oldest one, of which it lets go of hundreds at once, and a program may have printed
 * before it told the first time: so what it has there has to be what stood where the mark began. `up`: that is the end of
 * the text, and what it has too much behind it is cut off. null where the text is another one.
 */
export function tidied({ from: { row, col }, cells }: Pick<Mark, "from" | "cells">, up: boolean, text: string): string | null {
  const rows = up ? cells.slice(0, row + 1) : cells.slice(row), seen = rows.map((cells, at) => (up ? cells.slice(0, at === row ? col + 1 : undefined) : cells.slice(at === 0 ? col : 0)).join("").trimEnd()).join("\n");
  const { letters, ends } = lettersOf(text), there = lettersOf(seen).letters;
  if (!there) return text;
  // lines that are all alike are told apart by the rest of what stood there
  const parts = [SAME, there.length].map((many) => { const length = Math.min(many, letters.length); return up ? there.slice(there.length - length) : there.slice(0, length); });
  if (!up) return letters.startsWith(parts[there.includes(parts[0]!, 1) ? 1 : 0]!) ? text : null;
  // twice there, nobody knows which one it was
  const part = parts.find((part) => letters.includes(part) && letters.indexOf(part) === letters.lastIndexOf(part));
  if (!part) return null;
  const last = letters.indexOf(part) + part.length, signs = /[^\p{L}\p{N}]*$/u.exec(seen)![0].replace(/\s+/g, "");
  let end = ends[last - 1]!;
  for (const sign of signs) {
    const at = end + text.slice(end).search(/\S/);
    if (at < end || !text.startsWith(sign, at)) return last === letters.length ? text : text.slice(0, ends[last - 1]);
    end = at + sign.length;
  }
  return text.slice(0, end);
}
/** Letters and digits alone, and where in the text each ends: blanks and signs are not everywhere told alike. */
function lettersOf(text: string): { letters: string; ends: number[] } {
  let letters = "";
  const ends: number[] = [];
  for (const { 0: letter, index } of text.matchAll(/[\p{L}\p{N}]/gu)) for (const unit of letter.split("")) { letters += unit; ends.push(index + letter.length); }
  return { letters, ends };
}
