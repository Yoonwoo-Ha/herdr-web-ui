/** herdr's tab.move counts insertion boundaries before removing the source tab. */
export function movedTabOrder(ids: readonly string[], tabId: string, insertIndex: number): string[] | null {
  const source = ids.indexOf(tabId);
  if (source < 0 || !Number.isInteger(insertIndex) || insertIndex < 0 || insertIndex > ids.length) return null;
  const target = insertIndex > source ? insertIndex - 1 : insertIndex;
  if (target === source) return null;
  const order = [...ids];
  order.splice(source, 1);
  order.splice(target, 0, tabId);
  return order;
}

export function adjacentTabBoundary(ids: readonly string[], tabId: string, direction: -1 | 1): number | null {
  const source = ids.indexOf(tabId);
  if (source < 0 || source + direction < 0 || source + direction >= ids.length) return null;
  return direction < 0 ? source - 1 : source + 2;
}

export function drawnTabBoundary(places: readonly number[], at: number): number {
  return at === 0 ? places[0]! : places[at - 1]! + 1;
}

export function tabDropBoundary(rects: readonly { left: number; right: number }[], x: number): number {
  const before = rects.findIndex((rect) => x < (rect.left + rect.right) / 2);
  return before < 0 ? rects.length : before;
}

/** The groups the row draws: its first `still` tabs (a Collie's), which stay where they are, the pinned ones up to `lead`, and the rest. */
const groupEdges = (at: number, lead: number, still: number, length: number): readonly [number, number] =>
  at < still ? [at, at + 1] : at < lead ? [still, lead] : [lead, length];

/**
 * The row draws its first `lead` tabs as a group of their own (the pinned tabs, lib/tabPins.ts), and a tab moves only
 * among its own group: a boundary outside the group becomes the group's nearest edge.
 */
export function groupTabBoundary(drawn: readonly string[], lead: number, tabId: string, boundary: number, still = 0): number {
  const [first, last] = groupEdges(drawn.indexOf(tabId), lead, still, drawn.length);
  return Math.min(last, Math.max(first, boundary));
}

/**
 * The row draws pinned tabs first while herdr keeps its own order, so a move asked for in the drawn row is told to
 * herdr in its order: the boundary there (counted before removing the tab, as herdr counts) that puts the tab beside
 * the same neighbour of its group. null when the drawn row would not change, or the tab would leave its group.
 */
export function herdrTabBoundary(order: readonly string[], drawn: readonly string[], lead: number, tabId: string, boundary: number, still = 0): number | null {
  const asked = movedTabOrder(drawn, tabId, boundary);
  if (asked === null) return null;
  const [first, last] = groupEdges(drawn.indexOf(tabId), lead, still, drawn.length);
  const own = (id: string | undefined): boolean => id !== undefined && drawn.indexOf(id) >= first && drawn.indexOf(id) < last;
  const at = asked.indexOf(tabId);
  if (at < first || at >= last) return null;
  const after = asked[at + 1];
  const before = asked[at - 1];
  const told = own(after) ? order.indexOf(after!) : own(before) ? order.indexOf(before!) + 1 : null;
  return told !== null && movedTabOrder(order, tabId, told) !== null ? told : null;
}
