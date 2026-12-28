export interface Point { x: number; y: number }

/** What the finger `id` does to what lies under all of them as it goes to `to`: it is moved, and made `by` so much larger around `at` where there is another one. null for one that did not begin there. */
export function drags(all: Map<number, Point>, id: number, to: Point): { across: number; down: number; by: number; at: Point } | null {
  const before = all.get(id), other = [...all].find(([one]) => one !== id)?.[1];
  if (!before) return null;
  all.set(id, to);
  if (!other) return { across: to.x - before.x, down: to.y - before.y, by: 1, at: to };
  const apart = (one: Point): number => Math.max(1, Math.hypot(one.x - other.x, one.y - other.y));
  return { across: (to.x - before.x) / 2, down: (to.y - before.y) / 2, by: apart(to) / apart(before), at: { x: (before.x + other.x) / 2, y: (before.y + other.y) / 2 } };
}
