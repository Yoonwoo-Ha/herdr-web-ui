import { isPage, type Open } from "./open.ts";
import { frontOf, isFile, tabsIn } from "./with-open.ts";

/** Where a box stands in the column, the lowest number on top: the tabs share the place of the first of them, and a file on its own is below all others. */
export function orderOf(all: readonly Open[], box: Open): number {
  const tabs = tabsIn(all), at = all.indexOf(box);
  return tabs.includes(box) ? all.indexOf(tabs[0]!) : isFile(box) ? all.length + at : at;
}

/** No box is given so little that a next one could not be seen: the style keeps each as high as `LEAST_PX` whatever this says. */
const LEAST = 0.1;
export const LEAST_PX = 192;
/** Of its height a box has so much as its padding, whatever its part is: what they share is the rest. */
export const PADDING_PX = 6;

/** What was given to the place a box stands in: the tabs have one height, also where one came after that was given. */
const tallOf = (tabs: readonly Open[], box: Open): number | undefined => tabs.includes(box) ? tabs.find(({ tall }) => tall !== undefined)?.tall : box.tall;

/**
 * The boxes in sight from the top down, each with its `part` of the height without their padding, where 1 is an even one. One that nobody gave
 * a height gets what the others leave of that, so one that is closed and opened again is as high as it was.
 */
export function partsOf(all: readonly Open[]): { box: Open; part: number }[] {
  const tabs = tabsIn(all), front = frontOf(all);
  const talls = all.filter((box) => box === front || !tabs.includes(box)).sort((one, other) => orderOf(all, one) - orderOf(all, other))
    .map((box) => ({ box, tall: tallOf(tabs, box) }));
  const sum = (of: readonly { tall?: number | undefined }[]): number => of.reduce((sum, { tall = 0 }) => sum + tall, 0);
  const free = talls.filter(({ tall }) => tall === undefined).length, each = Math.max(LEAST, (talls.length - sum(talls)) / free);
  const given = talls.map(({ box, tall = each }) => ({ box, tall })), by = talls.length / sum(given);
  return given.map(({ box, tall }) => ({ box, part: tall * by }));
}

/**
 * The boxes once those on the screen have these `heights`, in pixels, by their ids. It takes those of all of them and not of
 * the two that were drawn alone: one that the style kept higher than its part has that height from then on, or the next
 * line that is drawn would move it. One that is not shown, as a file is not where a device may only watch, keeps its own.
 * So does the page of another tab, beside files that are the same in all of them: it is as high beside those as it was.
 */
export function withHeights(all: readonly Open[], heights: ReadonlyMap<number, number>): readonly Open[] {
  const tabs = tabsIn(all), front = tabs.find(({ id }) => heights.has(id)), sum = (of: readonly number[]): number => of.reduce((sum, one) => sum + one, 0);
  const even = sum([...heights.values()].map((height) => height - PADDING_PX)) / heights.size, partOf = (id: number): number | undefined => { const height = heights.get(id); return height === undefined ? undefined : (height - PADDING_PX) / even; };
  const given = all.map((box) => {
    const tall = partOf((front && tabs.includes(box) ? front : box).id);
    return tall === undefined ? box : { ...box, tall };
  });
  const files = all.filter((box) => heights.has(box.id) && !isPage(box)), before = sum(files.map((box) => tallOf(tabs, box) ?? 1)), by = sum(files.map(({ id }) => partOf(id)!)) / before;
  return files.length === 0 ? given : given.map((box) => isPage(box) && !heights.has(box.id) && box.tall !== undefined ? { ...box, tall: box.tall * by } : box);
}
