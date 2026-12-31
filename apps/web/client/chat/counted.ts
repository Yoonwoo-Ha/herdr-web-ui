import type { Tokens } from "marked";

/**
 * What the items of a numbered list show: `numbers`, whether each is its `own` and not one more than that before it, and in
 * how many `digits` the widest is written. A person who answers `1.` and `3.` means these; `1. 1. 1.` leaves the counting to who shows it.
 */
export function countedIn({ start, items }: Tokens.List): { numbers: number[]; own: boolean; digits: number } {
  const written = items.map(({ raw }) => parseInt(raw.trimStart(), 10)), own = written[1] !== written[0];
  const numbers = own ? written : written.map((_, i) => Number(start) + i);
  return { numbers, own, digits: String(numbers.reduce((most, one) => Math.max(most, one), 0)).length };
}
