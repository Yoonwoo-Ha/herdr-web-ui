export type Sign = "+" | "-" | "@" | "";

/** So many lines may two texts differ in to be compared line by line: a phone takes a few hundredths of a second for that. */
const MOST = 1_000;
/**
 * The lines that both have in one order, as many as there can be, each by its place in the one and in the other; null where they differ too much. It takes as long
 * as the two differ, and not as long as they are: a file of thousands of lines may have a change at each of its ends (E. W. Myers, An O(ND) Difference Algorithm, 1986).
 */
function common(a: readonly string[], b: readonly string[]): [number, number][] | null {
  // by how many lines more of `a` than of `b` one is past: how far one gets in `a` with so many changes, and that for each number of changes before
  const far = new Int32Array(2 * MOST + 3), mid = MOST + 1, before: Int32Array[] = [];
  /** Whether the last change of `d` on this way is a new line. */
  const isNew = (d: number, k: number, at: (k: number) => number): boolean => k === -d || (k !== d && at(k - 1) < at(k + 1));
  for (let d = 0; d <= MOST; d++) {
    for (let k = -d; k <= d; k += 2) {
      const at = (k: number): number => far[mid + k]!;
      let i = d === 0 ? 0 : isNew(d, k, at) ? at(k + 1) : at(k - 1) + 1;
      while (i < a.length && i - k < b.length && a[i] === b[i - k]) i++;
      far[mid + k] = i;
      if (i < a.length || i - k < b.length) continue;
      // and back from the end, over the lines that are the same
      const pairs: [number, number][] = [];
      for (let to = i, way = k, changes = d; changes >= 0; changes--) {
        const at = (k: number): number => before[changes - 1]![k + changes - 1]!, came = changes > 0 && isNew(changes, way, at), from = changes === 0 ? 0 : came ? at(way + 1) : at(way - 1) + 1;
        for (let line = to - 1; line >= from; line--) pairs.push([line, line - way]);
        if (changes > 0) { to = came ? from : from - 1; way += came ? 1 : -1; }
      }
      return pairs.reverse();
    }
    before.push(far.slice(mid - d, mid + d + 1));
  }
  return null;
}

/** What became of the lines of a text: those that are the same, that went and that came. */
export function linesOf(before: string, after: string): [Sign, string][] {
  const [old, now] = [before, after].map((text) => text === "" ? [] : text.replace(/\n$/, "").split("\n")) as [string[], string[]], told: [Sign, string][] = [];
  let from = 0, end = 0;
  while (from < old.length && from < now.length && old[from] === now[from]) from++;
  while (end < old.length - from && end < now.length - from && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  // a line that stands in one of them alone went or came, whatever is around it: a text that was written anew is compared at once
  const places = (lines: readonly string[], others: readonly string[]): number[] => { const there = new Set(others.slice(from, others.length - end)); return lines.slice(from, lines.length - end).flatMap((line, i) => there.has(line) ? [from + i] : []); };
  const a = places(old, now), b = places(now, old);
  let i = 0, j = 0;
  const until = (gone: number, come: number): void => { while (i < gone) told.push(["-", old[i++]!]); while (j < come) told.push(["+", now[j++]!]); }, same = (): void => { told.push(["", old[i++]!]); j++; };
  while (i < from) same();
  for (const [one, other] of common(a.map((at) => old[at]!), b.map((at) => now[at]!)) ?? []) { until(a[one]!, b[other]!); same(); }
  until(old.length - end, now.length - end);
  while (i < old.length) same();
  return told;
}
