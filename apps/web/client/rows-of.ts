import { useRef } from "react";
import type { Choice } from "./more.tsx";

/** Each by what it stands for. Of two that nothing tells apart both are there. */
export function keyed(choices: readonly Choice[]): Map<string, Choice> {
  const all = new Map<string, Choice>();
  for (const choice of choices) {
    const own = choice.id ?? choice.label;
    let key = own;
    for (let n = 2; all.has(key); n += 1) key = `${own} ${n}`;
    all.set(key, choice);
  }
  return all;
}

/** What stands in a menu since it was opened: each row as it was last, by what it stands for, and which of them have come since. */
export interface Standing { rows: Map<string, Choice>; late: Set<string> }

/**
 * The rows as they stood when the menu was opened, each as it is now, and under them those that have come since: none moves under a pointer
 * that is on its way. One that is gone does nothing. Each has the same `id` for as long, whatever its words become: made anew it would lose
 * the keyboard, and the press that has begun on it.
 */
export function stand(standing: Standing, choices: readonly Choice[]): readonly (Choice & { id: string })[] {
  const all = keyed(choices);
  // what one row led to has rows of its own
  if (![...standing.rows.keys()].some((key) => all.has(key))) { standing.rows = new Map(all); standing.late = new Set(); }
  for (const [key, choice] of all) { if (!standing.rows.has(key)) standing.late.add(key); standing.rows.set(key, choice); }
  const { rows, late } = standing, [first] = late;
  return [...rows].map(([id, last]) => {
    const { part, ...choice } = all.get(id) ?? { icon: last.icon, label: last.label, uses: null, off: true, ...last.hint !== undefined && { hint: last.hint }, ...last.sign !== undefined && { sign: last.sign }, ...last.part !== undefined && { part: last.part } };
    // those that came make one part of their own, whatever they belong to
    return { ...choice, id, ...id === first ? { part: "" } : !late.has(id) && part !== undefined && { part } };
  });
}
export function useStood(choices: readonly Choice[]): ReturnType<typeof stand> {
  const standing = useRef<Standing>(null);
  return stand(standing.current ??= { rows: new Map(), late: new Set() }, choices);
}
