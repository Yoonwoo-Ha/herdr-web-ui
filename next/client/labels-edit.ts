import { beside, labelsIn, numberedBeside, type Pictures, samePictures, type Words } from "./labels.ts";

// What only the message box needs of the labels: labels.ts comes with the first picture of the page, and this with the box.

/** `next` between `before` and `after`, which have `pictures`. */
export function between(before: string, after: string, pictures: Pictures, next: Omit<Words, "files">): { before: string; text: string; after: string; pictures: Pictures } {
  const all = beside({ text: `${before}\0${after}`, files: [], pictures }, { ...next, files: [] }), put = numberedBeside(all, { ...next, files: [] }), [first = "", last = ""] = all.text.split("\0");
  return { before: first, text: put.text, after: last, pictures: new Map([...all.pictures, ...put.pictures]) };
}

/** One change of a text: what stood from `from` to `to` gave way to what ends at `end` now. */
export interface Change { from: number; to: number; end: number }
/** What turned `before` into `after`, where it left the caret; `marked` was selected then, which tells it best where all of that and no more gave way. */
export function changeOf(before: string, after: string, caret: number, marked?: Pick<Change, "from" | "to"> | null): Change {
  if (marked) {
    const { from, to } = marked, end = after.length - (before.length - to);
    if (end >= from && before.slice(0, from) === after.slice(0, from) && before.slice(to) === after.slice(end)) return { from, to, end };
  }
  const most = Math.min(before.length, after.length);
  let rest = 0, from = 0;
  while (rest < Math.min(most, after.length - caret) && before[before.length - 1 - rest] === after[after.length - 1 - rest]) rest++;
  while (from < most - rest && before[from] === after[from]) from++;
  return { from, to: before.length - rest, end: after.length - rest };
}
/** Where a place in `text` is after that made it: before what was put in there, and not within a word that somebody writes on. */
export function follow(at: number, { from, to, end }: Change, text: string): number {
  if (at > to) return at + end - to;
  const place = Math.min(at, from), word = /\S+$/.exec(text.slice(0, place));
  return at === from && end > from && word && /^\S/.test(text.slice(place)) ? word.index : place;
}
/** Of `pictures`, those with a label that a change did not reach: the same words put in its place are words. */
export const untouched = (before: string, pictures: Pictures, { from, to }: Change): Pictures => new Map(labelsIn(before).flatMap(({ n, ...at }) => { const file = at.to <= from || at.from >= to ? pictures.get(n) : undefined; return file ? [[n, file] as const] : []; }));
/** What a change left of the labels that it cut into, from the last one to the first: no picture has them any more. */
export function brokenBy(before: string, pictures: Pictures, change: Change): [from: number, to: number][] {
  const { from, to, end } = change, all: [number, number][] = [];
  for (const label of labelsIn(before)) {
    if (!pictures.has(label.n) || label.to <= from || label.from >= to || (from <= label.from && to >= label.to)) continue;
    if (label.to > to) all.push([end, end + label.to - to]);
    if (label.from < from) all.push([label.from, from]);
  }
  return all.sort((a, b) => b[0] - a[0]);
}

/** So many steps back a picture is found again: a browser takes back about as many. */
const STEPS = 200;
/**
 * What the box held after each change. An undo or a redo goes to the nearest state with the text it brings, and has the
 * pictures of that one: a number may have been another picture's since.
 */
export class Steps {
  #all: { text: string; pictures: Pictures }[] = [];
  #at = -1;
  /** What the box holds now by the last change that was told. */
  get now(): { text: string; pictures: Pictures } | undefined { return this.#all[this.#at]; }
  /** Another text stands there, of which the browser takes nothing back. */
  begin(text: string, pictures: Pictures): void { this.#all = [{ text, pictures }]; this.#at = 0; }
  add(text: string, pictures: Pictures): void {
    this.#all.splice(this.#at + 1, Infinity, { text, pictures });
    // those between which nothing but words changed go first
    const same = (at: number): boolean => at < 0 || samePictures(this.#all[at]!.pictures, this.#all[at + 1]!.pictures);
    if (this.#all.length > STEPS) this.#all.splice(Math.max(0, this.#all.findIndex((_, at) => at < this.#all.length - 1 && same(at - 1) && same(at))), 1);
    this.#at = this.#all.length - 1;
  }
  /** The pictures of `text`, to which an undo (`by` -1) or a redo (1) came; undefined where it never stood there. */
  go(text: string, by: 1 | -1): Pictures | undefined {
    for (let at = this.#at + by; this.#all[at]; at += by) if (this.#all[at]!.text === text) { this.#at = at; return this.#all[at]!.pictures; }
    return undefined;
  }
}
