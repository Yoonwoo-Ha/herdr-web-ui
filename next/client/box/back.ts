import { agentAt, frontOf, type Open, type Place, same, tabsIn, withFront } from "./open.ts";

/** The box `id` as it was a step before. An agent that has another box by now is passed over, and so is one of which `stays` says that it is no more. */
export const withBack = (all: readonly Open[], id: number, stays: (was: Place) => boolean = () => true): readonly Open[] => all.map((box) => {
  if (box.id !== id) return box;
  const at = box.was.findLastIndex((was) => !agentAt(was.at) || (stays(was) && !all.some((other) => other !== box && same(other, was))));
  return at < 0 ? box.was.length > 0 ? { ...box, was: [] } : box : { ...box, ...box.was[at]!, was: box.was.slice(0, at) };
});

/**
 * What stands in `box` goes on to `at`, unless something else was opened there meanwhile, of which it may not know yet.
 * `meant`: that is the file its name stood for. Where it was open already, there or in another box, all is as it was before.
 */
export function withNext(all: readonly Open[], box: Open, at: string, meant = false): readonly Open[] {
  if (!all.includes(box)) return all;
  const before = box.was.at(-1), place = { pane: box.pane, at }, stands = meant && all.find((other) => other !== box && same(other, place));
  if (meant && before && (stands || same(before, place))) return withBack(all, box.id);
  // a tab that is out of sight brings nothing before what somebody looks at now
  const shows = !tabsIn(all).includes(box) || frontOf(all) === box, rest = all.filter((other) => other !== box);
  return stands ? shows ? withFront(rest, stands.id) : rest : all.map((other) => other === box ? { ...box, at } : other);
}
