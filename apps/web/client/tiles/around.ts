import { fair, panesIn } from "../../../../packages/wire/shape.ts";
import { Shape } from "../../../../packages/wire/v1-first.ts";

/** The place of the tab in front, whichever that is, among what is only shown around it: that goes by the name of its pane, `address|pane`. */
export const TAB = "";

/** The shape without the places that go: the room of each is its neighbour's. */
export function without(all: Shape, goes: (id: string) => boolean): Shape | null {
  if ("pane" in all) return goes(all.pane) ? null : all;
  const first = without(all.first, goes), second = without(all.second, goes);
  return first && second ? { ...all, share: fair(all.share), first, second } : first ?? second;
}

/**
 * How the tab in front and all that is `shown` around it stand, by what is written down of that (`kept`). What has no place
 * there, as an earlier page has put it, stands at the right of all, one under the other, as it did there.
 */
export function around(kept: unknown, shown: readonly string[]): Shape {
  const { data } = Shape.safeParse(kept), ids = data ? panesIn(data) : [];
  // one without the tab, or with something twice, says nothing: the tab is never missing
  const all = ids.includes(TAB) && new Set(ids).size === ids.length ? without(data!, (id) => id !== TAB && !shown.includes(id))! : { pane: TAB };
  const [top, ...under] = shown.filter((one) => !panesIn(all).includes(one));
  return top === undefined ? all : { split: "right", share: 0.5, first: all, second: under.reduce<Shape>((column, one, i) => ({ split: "down", share: (i + 1) / (i + 2), first: column, second: { pane: one } }), { pane: top }) };
}

/** A part of the screen, each number a share of the whole. */
export interface Area { left: number; top: number; width: number; height: number }
/** The line between the two halves of a split, and the split it belongs to. */
export interface Divider {
  path: boolean[]; across: boolean; share: number; area: Area;
  /** The first pane on each side, which stays the first when one is opened beside it: with another there it is another line. */
  between: readonly [string, string];
}
const WHOLE: Area = { left: 0, top: 0, width: 1, height: 1 };

/** Where each pane of a shape stands in `area`, and what can be drawn aside between them. */
export function place(shape: Shape, area = WHOLE, path: boolean[] = []): { panes: { id: string; area: Area }[]; dividers: Divider[] } {
  if ("pane" in shape) return { panes: [{ id: shape.pane, area }], dividers: [] };
  const across = shape.split === "right", { left, top, width, height } = area, { share } = shape;
  const first = place(shape.first, across ? { ...area, width: width * share } : { ...area, height: height * share }, [...path, false]);
  const second = place(shape.second, across ? { ...area, left: left + width * share, width: width * (1 - share) } : { ...area, top: top + height * share, height: height * (1 - share) }, [...path, true]);
  return { panes: [...first.panes, ...second.panes], dividers: [{ path, across, share, area, between: [panesIn(shape.first)[0]!, panesIn(shape.second)[0]!] }, ...first.dividers, ...second.dividers] };
}
