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

/**
 * The rows as they stood when the menu was opened, each as it is now, and under them those that have come since: none moves under a pointer
 * that is on its way. One that is gone does nothing.
 */
export function useStood(choices: readonly Choice[]): readonly Choice[] {
  const all = keyed(choices), was = useRef(new Map(all)), late = useRef(new Set<string>());
  // what one row led to has rows of its own
  if (![...was.current.keys()].some((key) => all.has(key))) { was.current = new Map(all); late.current = new Set(); }
  for (const [key, choice] of all) { if (!was.current.has(key)) late.current.add(key); was.current.set(key, choice); }
  const [first] = late.current;
  return [...was.current].map(([key, last]) => {
    const { part, ...choice } = all.get(key) ?? { icon: last.icon, label: last.label, off: true, ...last.hint !== undefined && { hint: last.hint }, ...last.sign !== undefined && { sign: last.sign }, ...last.part !== undefined && { part: last.part } };
    // those that came make one part of their own, whatever they belong to
    return key === first ? { ...choice, part: "" } : late.current.has(key) || part === undefined ? choice : { ...choice, part };
  });
}
