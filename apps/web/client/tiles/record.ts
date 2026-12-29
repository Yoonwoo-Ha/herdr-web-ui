import type { Shape } from "../../../../packages/wire/v1.ts";
import type { Open, Place } from "../box/open.ts";
import { MOST, put, putRight, shareBetween, type There } from "./aim.ts";
import { around } from "./around.ts";

/**
 * What is only shown around the tab in front is written down as a box for each (box/open.ts): a program that stays where
 * it is, so nothing here asks anything of a PC. Each box has the shape of all of them, which is there whichever of them
 * goes. An earlier page knows no places, and leaves that as it is.
 */
export const keyOf = ({ at }: Pick<Place, "at">): string => decodeURIComponent(at.slice("agent/".length));
/** One that is not on the screen now, as the tab in front has it itself or its PC is away, has its place in it too. */
const shapeOf = (all: readonly Open[]): Shape => around(all.find((box) => box.around)?.around, all.map(keyOf));
const stand = (all: readonly Open[], shape: Shape): readonly Open[] => { const now = around(shape, all.map(keyOf)); return all.map((box) => ({ ...box, around: now })); };
/** One can go back so many steps. */
const STEPS = 20;

/** A program by its pane, `address|pane`, in that run of its PC. */
export interface Ran { key: string; run: string | undefined }

/**
 * What is shown once `one` was let go of `to` there, where those `seen` are on the screen now. For who draws nothing (null)
 * that is the right of the tab, or, where no more may be shown, the place of what came last. What it takes the place of
 * is a step back in its box.
 */
export function shown(all: readonly Open[], { key, run }: Ran, to: There | null, seen: readonly string[]): readonly Open[] {
  const now = all.filter((box) => keyOf(box) !== key && seen.includes(keyOf(box))), there = to ?? (now.length < MOST ? null : { at: keyOf(now.at(-1)!), side: null });
  const had = all.find((box) => keyOf(box) === key), into = had || there?.side !== null ? undefined : all.find((box) => keyOf(box) === there.at);
  const place: Place = { pane: "", at: `agent/${encodeURIComponent(key)}`, run };
  const next: Open = had ? { ...had, ...place } : into ? { ...into, ...place, was: [...into.was, { pane: into.pane, at: into.at, run: into.run }].slice(-STEPS) } : { ...place, id: Math.max(0, ...all.map(({ id }) => id)) + 1, was: [] };
  // no more than so many are shown beside any tab: one that is not seen now, or has ended, leaves for what comes
  const others = all.filter((box) => box !== had && box !== into), leave = others.filter((box) => !seen.includes(keyOf(box))).slice(0, Math.max(0, others.length + 1 - MOST)), before = shapeOf(all);
  return stand([...others.filter((box) => !leave.includes(box)), next], there ? put(before, key, there) : putRight(before, key));
}

/** What is shown without this one, whose room is its neighbour's. */
export const without1 = (all: readonly Open[], id: number): readonly Open[] => stand(all.filter((box) => box.id !== id), shapeOf(all));
/** What is shown with that in the place of this one that stood there before. One that has another place by now is passed over, and so is one of which `stays` says that it is no more. */
export function back(all: readonly Open[], id: number, stays: (was: Place) => boolean): readonly Open[] {
  const box = all.find((one) => one.id === id)!, at = box.was.findLastIndex((was) => stays(was) && !all.some((one) => keyOf(one) === keyOf(was)));
  const then = { ...box, ...box.was[at], was: box.was.slice(0, Math.max(0, at)) };
  return stand(all.map((one) => one === box ? then : one), put(shapeOf(all), keyOf(then), { at: keyOf(box), side: null }));
}
/** What is shown with the line between these two drawn aside. */
export const shared = (all: readonly Open[], between: readonly [string, string], share: number): readonly Open[] => stand(all, shareBetween(shapeOf(all), between, share));
