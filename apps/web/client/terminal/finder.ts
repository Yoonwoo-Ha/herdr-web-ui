import type { Cell, Range, TerminalView } from "../../../../packages/terminal/index.ts";
import { type Find, Found } from "../../../../packages/wire/old-lines.ts";
import { within } from "../outbox.ts";
import { fetch } from "../way.ts";

/** What came of it: so many places, and which of them one is at, from 1, the oldest. */
export type Count = { total: number; number: number } | "looking" | "failed" | null;

/** While a program prints, its text is looked through so often. */
const AGAIN_MS = 250;
/** Nobody waits longer for the newest lines, or no turn of the wheel would go out meanwhile. */
const END_MS = 3_000;
const before = (one: Cell, other: Cell): boolean => one.row < other.row || (one.row === other.row && one.col < other.col);
const isAt = (one: Range, other: Range): boolean => one.start.row === other.start.row && one.start.col === other.start.col;
/** Whether `there` is what was looked for. Spaces do not count: a row may end in one because the next letter takes two cells. */
const reads = (there: string, wanted: string): boolean => {
  const letters = (text: string): string => (/\p{Lu}/u.test(wanted) ? text : text.toLowerCase()).replace(/\s/g, "");
  return letters(there) === letters(wanted);
};

/**
 * Finds a text in a terminal, also in its old lines, and marks it wherever it shows. The engine finds it where those lines
 * are kept here. Else the runtime does, for everybody who looks, and here only the screen is known.
 */
export class Finder {
  #text = "";
  /** Where one is: from the oldest line where they are kept here, else from the first one that shows. */
  #at: Range | null = null;
  /** And as the runtime told it. */
  #told: Find["from"] = null;
  #found: Found | null = null;
  /** The screen the runtime told of may still be on its way. */
  #comes = false;
  /** The text of the terminal that was looked through. */
  #revision = 0;
  #looking: ReturnType<typeof setTimeout> | undefined;
  /** The runtime does one after the other. What waits is not asked any more once something else is looked for, or nothing. */
  #asked: Promise<unknown> = Promise.resolve();
  #turn = 0;
  /** What is asked is for nothing once nobody looks for it any more: it would move the lines under everybody. */
  #over = new AbortController();
  /** How much is asked and not answered. */
  #open = 0;

  /** `behind`: so many lines are further down than what the runtime shows now. */
  constructor(private readonly view: TerminalView, private readonly keeps: boolean, private readonly url: string, private readonly tells: { count(count: Count): void; behind(lines: number): void }) {}

  /** Goes to the next place up or down from the last one, or from what shows. */
  async go(text: string, to: Find["to"]): Promise<void> {
    const at = text === this.#text ? this.#at : null, told = text === this.#text ? this.#told : null;
    this.#text = text;
    if (this.keeps) {
      const all = this.view.find(text), from = at ? (to === "up" ? at.start : at.end) : { row: this.view.top + (to === "up" ? this.view.rows : 0), col: to === "up" ? 0 : -1 };
      const next = to === "up" ? all.findLastIndex(({ end }) => before(end, from)) : all.findIndex(({ start }) => before(from, start));
      this.#at = all[next >= 0 ? next : to === "up" ? all.length - 1 : 0] ?? null;
      return this.#mark(true, all);
    }
    this.tells.count("looking");
    // what the last answer told of comes too late now
    this.#comes = false;
    const turn = ++this.#turn, found = await this.#ask({ text, to, from: told, columns: this.view.columns });
    if (this.#turn !== turn) return;
    this.#found = found;
    this.#tell();
    if (!found) return;
    this.#at = this.#told = found.at;
    this.#comes = found.at !== null;
    this.#mark(false);
  }

  #tell(): void { this.tells.count(this.#found ? { total: this.#found.total, number: this.#found.at?.number ?? 0 } : "failed"); }

  #mark(seek: boolean, all = this.view.find(this.#text)): void {
    const at = this.#at, number = at && this.keeps ? all.findIndex((place) => isAt(place, at)) + 1 : 0, stands = at !== null && (this.keeps ? number > 0 : reads(this.view.reads(at), this.#text));
    this.#revision = this.view.revision;
    this.view.places(all, stands ? at : null, seek || this.#comes);
    // once more, now that it shows
    if (stands && this.#comes) this.#tell();
    if (stands) this.#comes = false;
    else if (!this.#comes) this.#at = null;
    if (this.keeps) this.tells.count({ total: all.length, number });
  }

  /** What was printed since is looked through too. */
  drawn(): void {
    if (!this.#text || this.view.revision === this.#revision) return;
    this.#looking ??= setTimeout(() => {
      this.#looking = undefined;
      this.#mark(false);
    }, this.#comes ? 0 : AGAIN_MS);
  }

  close(): void {
    this.end();
  }

  /** What is still asked moves nothing any more. Whether there was something. */
  drop(): boolean {
    if (!this.#open) return false;
    this.#turn++;
    this.#over.abort();
    this.#over = new AbortController();
    this.tells.count(null);
    return true;
  }

  /** Nothing is marked any more. */
  end(): void {
    this.drop();
    clearTimeout(this.#looking);
    this.#looking = undefined;
    this.#text = "";
    this.#at = this.#told = null;
    this.#comes = false;
    this.view.places([], null);
    this.tells.count(null);
  }

  /** The runtime shows the newest lines again. Settles also where it does not answer. */
  async toEnd(): Promise<void> { await this.#ask({ text: null, to: "down", from: null, columns: this.view.columns }, within(END_MS, this.#over.signal)); }

  /** What is asked from now on waits for `step`, which moves the same lines: come later it would take what was found out of sight. */
  after(step: Promise<unknown>): void { this.#asked = Promise.allSettled([this.#asked, step]).then(() => {}); }

  #ask(asked: Find, signal = this.#over.signal): Promise<Found | null> {
    this.#open++;
    const answer = this.#asked.then(async () => {
      try {
        if (signal.aborted) return null;
        const answer = await fetch(this.url, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(asked) });
        const found = answer.ok ? Found.parse(await answer.json()) : null;
        if (found && !signal.aborted) this.tells.behind(found.behind);
        return found;
      } catch { return null; } finally { this.#open--; }
    });
    this.#asked = answer;
    return answer;
  }
}
