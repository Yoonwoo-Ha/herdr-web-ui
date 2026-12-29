import type { Hunk } from "../../../../packages/wire/patch.ts";

/** From which sign of a line to which it is another one than before. */
export type Mark = readonly [from: number, to: number];
/** With less in common the two lines are not one that was changed, and all of it would be marked. */
const COMMON = 1 / 5;
const isWord = (sign: string | undefined): boolean => sign !== undefined && /[\p{L}\p{M}\p{N}_]/u.test(sign);

/** Where a changed line and the one it was differ, in whole words; null where they have little in common. */
export function marksOf(was: string, now: string): { was: Mark; now: Mark } | null {
  const least = Math.min(was.length, now.length);
  let from = 0, behind = 0;
  while (from < least && was[from] === now[from]) from++;
  while (behind < least - from && was.at(-1 - behind) === now.at(-1 - behind)) behind++;
  // what a line begins with says little: two of the same block stand equally far in
  const inset = Math.max(...[was, now].map((line) => /^\s*/.exec(line)![0].length));
  if (from + behind - Math.min(from, inset) < COMMON * (Math.max(was.length, now.length) - inset)) return null;
  while (from > 0 && isWord(was[from - 1]) && (isWord(was[from]) || isWord(now[from]))) from--;
  while (behind > 0 && isWord(was.at(-behind)) && (isWord(was[was.length - behind - 1]) || isWord(now[now.length - behind - 1]))) behind--;
  // a sign of two halves is one
  if (/[\ud800-\udbff]/.test(was[from - 1] ?? "")) from--;
  if (/[\udc00-\udfff]/.test(was[was.length - behind] ?? "")) behind--;
  return { was: [from, was.length - behind], now: [from, now.length - behind] };
}

/** By the place of a line among those of a hunk: of lines that went and as many that came right behind them, each is taken for what the other became. */
export function changedIn(lines: Hunk["lines"]): ReadonlyMap<number, Mark> {
  const marks = new Map<number, Mark>();
  for (let at = 0; at < lines.length;) {
    const count = (sign: "+" | "-", from: number): number => { let to = from; while (lines[to]?.sign === sign) to++; return to - from; };
    const gone = count("-", at), came = count("+", at + gone);
    if (gone === came) for (let i = at; i < at + gone; i++) {
      const both = marksOf(lines[i]!.text, lines[i + gone]!.text);
      if (!both) continue;
      if (both.was[0] < both.was[1]) marks.set(i, both.was);
      if (both.now[0] < both.now[1]) marks.set(i + gone, both.now);
    }
    at += gone + came || 1;
  }
  return marks;
}
