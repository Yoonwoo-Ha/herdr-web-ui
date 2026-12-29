import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Shape } from "../../../../packages/wire/v1.ts";
import { type Area, place, TAB, without } from "./around.ts";

export type Side = "left" | "right" | "up" | "down";
/** At a side of what stands `at`, or with `side` null in its place. */
export interface There { at: string; side: Side | null }

/** So many are shown around the tab at most. */
export const MOST = 3;
/** Nothing is given less of the screen than that, in pixels. */
const LEAST = { width: 240, height: 120 };
/** The outer quarter of a place is its side, and one goes over to the next side only so far past the line between them: a hand is never quite still. */
const BAND = 0.25, STAYS = 0.05;
const SIDES: readonly Side[] = ["left", "right", "up", "down"], isAcross = (side: Side): boolean => side === "left" || side === "right";

const leaf = (all: Shape, to: (id: string) => Shape): Shape => "pane" in all ? to(all.pane) : { ...all, first: leaf(all.first, to), second: leaf(all.second, to) };
/** The shape once `one` was let go of there: with half of the room at a side of what stands there, or in its place. One that was shown already leaves its own, or gives it to that one. */
export function put(all: Shape, one: string, { at, side }: There): Shape {
  if (side === null) return leaf(all, (id) => ({ pane: id === at ? one : id === one ? at : id }));
  const before = side === "left" || side === "up", split = isAcross(side) ? "right" : "down";
  return leaf(without(all, (id) => id === one)!, (id) => id !== at ? { pane: id } : { split, share: 0.5, first: { pane: before ? one : id }, second: { pane: before ? id : one } });
}

/** How many stand one under the other. */
const rows = (all: Shape): number => "pane" in all || all.split === "right" ? 1 : rows(all.first) + rows(all.second);
/** Something stands at the right of the tab. */
const hasRight = (all: Shape): boolean => !("pane" in all) && (all.split === "right" && panesIn(all.first).includes(TAB) || hasRight(all.first) || hasRight(all.second));
/** The shape with `one` at the right of the tab, under all that stands there and with an even share of the height: where it goes that nobody draws. */
export function putRight(all: Shape, one: string): Shape {
  const into = (part: Shape): Shape => {
    if ("pane" in part) return { split: "right", share: 0.5, first: part, second: { pane: one } };
    const { first, second } = part, high = rows(second);
    if (!panesIn(first).includes(TAB)) return { ...part, second: into(second) };
    return part.split === "down" || hasRight(first) ? { ...part, first: into(first) } : { ...part, second: { split: "down", share: high / (high + 1), first: second, second: { pane: one } } };
  };
  return into(without(all, (id) => id === one)!);
}

/** Another share for the split that parts these two, also where others that are not shown now stand between them. */
export function shareBetween(all: Shape, between: readonly [string, string], share: number): Shape {
  if ("pane" in all) return all;
  if (panesIn(all.first).includes(between[0]) && panesIn(all.second).includes(between[1])) return { ...all, share };
  return { ...all, first: shareBetween(all.first, between, share), second: shareBetween(all.second, between, share) };
}

/** Where one goes, and the part of the screen that it has there; or where it cannot go, and why: as many as may be are shown already, or there is too little room. */
export type Aimed = { area: Area; there: There } | { area: Area; why: "full" | "small" };

/**
 * Where `one` would go from the point `x`, `y` of the screen, both from 0 to 1, that is as large as `room`; null where
 * nothing would come of it. At its outer quarter a place has its four sides. The middle of what is shown is its place,
 * and that of the tab goes to the nearer of left and right: nothing takes the place of the tab. `was`: where it would
 * have gone the moment before.
 */
export function aim(all: Shape, one: string, x: number, y: number, room: { width: number; height: number }, was: There | null = null): Aimed | null {
  const on = place(all).panes.find(({ area }) => x >= area.left && x < area.left + area.width && y >= area.top && y < area.top + area.height);
  if (!on || on.id === one) return null;
  const { id: at, area } = on, u = (x - area.left) / area.width, v = (y - area.top) / area.height, far: Record<Side, number> = { left: u, right: 1 - u, up: v, down: 1 - v };
  if (was?.at === at && was.side) far[was.side] -= STAYS;
  // what it has there is read from what comes of it: one that is shown already leaves room behind
  const to = (side: Side | null): Extract<Aimed, { there: There }> => { const there = { at, side }; return { there, area: place(put(all, one, there)).panes.find(({ id }) => id === one)!.area }; };
  const full = panesIn(all).filter((id) => id !== TAB && id !== one).length >= MOST;
  const sides = full ? [] : SIDES.filter((side) => { const { width, height } = to(side).area; return width * room.width >= LEAST.width && height * room.height >= LEAST.height; });
  const near = (of: readonly Side[]): Side | undefined => [...of].sort((a, b) => far[a] - far[b])[0], edge = near(sides.filter((side) => far[side] < BAND));
  if (edge || at !== TAB) return to(edge ?? null);
  const half = near(sides.filter(isAcross)) ?? near(sides);
  return half ? to(half) : { area, why: full ? "full" : "small" };
}
