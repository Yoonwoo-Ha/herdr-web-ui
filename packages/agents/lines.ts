import { hunksOf } from "../wire/patch.ts";
import type { Json } from "./jsonl.ts";

/** One line of a file: its words or, while nobody has told those, which one it was before. */
type Line = string | number;
export interface Counted { added: number; removed: number }

/** So many lines between the first change and the last are told apart in 25 ms. */
const MOST = 10_000;
/** No file of which a patch is worth its count is longer than this. */
const LONGEST = 1_000_000;

/** In its patches Claude Code writes a tab at the beginning of a line as two spaces. */
const plain = (line: string): string => line.replace(/\r$/, "").replace(/^\t+/, (tabs) => "  ".repeat(tabs.length));
const linesIn = (all: string): string[] => all === "" ? [] : all.replace(/\n$/, "").split("\n").map(plain);
/** Each with its end, as Git tells them apart. */
const endedIn = (all: string): string[] => all.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** The parts of a patch, in Git's words or as Claude Code keeps them: from which line on, as the file is after it, and its lines. */
const partsOf = (patch: unknown): { from: number; lines: { sign?: string | undefined; text: string }[] }[] => typeof patch === "string" ? hunksOf(patch)
  : (patch as Json[]).map(({ newStart, lines }) => ({ from: newStart, lines: (lines as string[]).filter((line) => !line.startsWith("\\")).map((line) => ({ sign: line[0], text: line.slice(1) })) }));

/**
 * How many lines two files have in common, in the same order, with a bit for each line of the first (Hyyrö 2004). A
 * library that also tells which ones takes 500 ms for 2,000 lines that were written anew, and this 2.
 */
function common(was: readonly Line[], is: readonly Line[]): number {
  const at = new Map<Line, bigint>(), all = (1n << BigInt(was.length)) - 1n;
  for (const [i, line] of was.entries()) at.set(line, (at.get(line) ?? 0n) | (1n << BigInt(i)));
  let left = all;
  for (const line of is) {
    const both = left & (at.get(line) ?? 0n);
    if (both) left = ((left + both) | (left - both)) & all;
  }
  return (all ^ left).toString(2).replaceAll("0", "").length;
}
/** How many lines a file has that it had not before, and the other way round; null where it is too much to count. */
function compared(was: readonly Line[], is: readonly Line[]): Counted | null {
  const shorter = Math.min(was.length, is.length);
  let above = 0, below = 0;
  while (above < shorter && was[above] === is[above]) above++;
  while (below < shorter - above && was.at(-1 - below) === is.at(-1 - below)) below++;
  const [before, now] = [was, is].map((lines) => lines.slice(above, lines.length - below)) as [Line[], Line[]];
  if (before.length > 0 && now.length > 0 && Math.max(before.length, now.length) > MOST) return null;
  const kept = common(before, now);
  return { added: now.length - kept, removed: before.length - kept };
}

/** A file before the edits of a turn and as they leave it. */
class Edited {
  #was: Line[] = [];
  #is: Line[] = [];
  /** `open`: it goes on below what is known of it, as it was, and nobody knows how far. */
  constructor(public open: boolean) {}

  /** Whether it has so many lines. */
  #reaches(lines: number): boolean {
    while (this.open && this.#is.length < lines && lines <= LONGEST) this.#is.push(this.#was.push(this.#was.length) - 1);
    return this.#is.length >= lines;
  }
  /** Whether a line says this. One whose words nobody knew says it from now on. */
  #says(at: number, text: string): boolean {
    const line = this.#is[at];
    if (typeof line === "number") this.#was[line] = this.#is[at] = text;
    return this.#is[at] === text;
  }
  /** This is all that stands in it now. False where that does not fit to what is known of it. */
  stands(all: string): boolean {
    const lines = linesIn(all);
    if (this.open && !(this.#reaches(lines.length) && this.#is.length === lines.length && lines.every((text, at) => this.#says(at, text)))) return false;
    this.open = false;
    this.becomes(lines);
    return true;
  }
  becomes(lines: string[]): void { this.#is = lines; }
  /** False where the patch does not fit, or changes nothing. */
  patch(patch: unknown): boolean {
    let changed = false;
    for (const { from, lines } of partsOf(patch)) {
      let at = from - 1;
      for (const { sign, text } of lines) {
        const line = plain(text);
        if (!(at >= 0) || !(sign === "+" ? this.#reaches(at) : this.#reaches(at + 1) && this.#says(at, line))) return false;
        if (sign === "-") this.#is.splice(at, 1); else if (sign === "+") this.#is.splice(at++, 0, line); else at++;
        changed ||= sign === "-" || sign === "+";
      }
    }
    return changed;
  }
  count(): Counted | null { return compared(this.#was, this.#is); }
}

/** All that stands in a file since an edit, where its record tells that: what it `took` out of what stood there `before`, and what it `put` in its place. */
function sinceOf({ deleted, before, all, took, put, each }: Json): string | null {
  if (deleted) return "";
  if (typeof all === "string") return all;
  if (![before, took, put].every((words) => typeof words === "string")) return null;
  // of a line that is to go Claude Code takes the end too
  const words = put === "" && !took.endsWith("\n") && before.includes(`${took}\n`) ? `${took}\n` : took;
  return !before.includes(words) ? null : each ? before.replaceAll(words, () => put) : before.replace(words, () => put);
}
/** All that stood in a file before the edits of a turn, and since; null where their records do not tell it. */
function wholeOf(edits: readonly Json[]): [was: string, is: string] | null {
  const [{ added, deleted, before, all }] = edits as [Json], was: unknown = added ? "" : deleted ? all : before, is = sinceOf(edits.at(-1)!);
  return typeof was === "string" && is !== null ? [was, is] : null;
}

/**
 * How many lines came into a file and went by the edits of a turn, all together, as Git would count them. A record has of
 * an edit what stood in the file `before` it, its `patch`, or `all` that stands in it since, and of a file that is gone
 * `all` that stood in it. null where nothing tells it, and where the lines do not fit since a command changed the file.
 */
export function linesOf(edits: readonly Json[]): Counted | null {
  const whole = wholeOf(edits);
  if (whole) return compared(endedIn(whole[0]), endedIn(whole[1]));
  const [{ added, before: first }] = edits as [Json], file = new Edited(!added), isKnown = !!added || typeof first === "string";
  // what stood in it before the last edit has all in it that was done until then, by a command too
  const from = isKnown ? Math.max(0, edits.findLastIndex(({ before }) => typeof before === "string")) : 0;
  try {
    if (from > 0 && typeof first === "string") file.stands(first);
    for (const { deleted, before, patch, all } of edits.slice(from)) {
      const now: unknown = deleted ? all : before, isWhole = deleted || typeof all === "string";
      if ((typeof now === "string" && !file.stands(now)) || !(isWhole ? !file.open : file.patch(patch))) return null;
      if (isWhole) file.becomes(deleted ? [] : linesIn(all));
    }
  } catch { return null; }
  return file.count();
}

const isNothing = (lines: Counted | null): boolean => lines?.added === 0 && lines.removed === 0;
/**
 * Whether the edits of a turn left a file as they found it. Where their records do not tell all that stood in it, by the
 * `lines` they make together: one that comes to nothing by itself is told only in part there, as where tabs became spaces.
 */
export function isUndone(edits: readonly Json[], lines: Counted | null): boolean {
  const whole = wholeOf(edits);
  return whole ? whole[0] === whole[1] : isNothing(lines) && !edits.some((edit) => isNothing(linesOf([edit])));
}
