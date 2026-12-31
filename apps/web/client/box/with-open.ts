import { go } from "../go.ts";
import { pageAt } from "../handed.ts";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf } from "../pcs.ts";
import { HOME } from "../way.ts";
import { change } from "./change.ts";
import { bare, fixed, placed } from "./first.ts";
import { boxesOf, BROWSER, type Open, type Place, thingAt } from "./open.ts";

/*
 * How the boxes beside a pane stand once something is opened there. It comes with what draws them (boxes.tsx): the first
 * picture needs no more than what was open before (open.ts).
 */
export const same = (one: Place, other: Place): boolean => thingAt(one.at) === thingAt(other.at) && one.pane === other.pane;
export const kindOf = ({ at }: Place): string => at.split("/")[0]!;
/** A file, a folder or what changed: each has a box of its own, and those that nobody pinned stand in one place, as tabs. */
export const isFile = ({ at }: Place): boolean => at === "changes" || at.startsWith("file/");
/** As many tabs stand there at most: one more takes the place of the one looked at longest ago. */
const MOST_TABS = 8;
export const tabsIn = (all: readonly Open[]): readonly Open[] => all.filter((box) => isFile(box) && !box.pinned);
/** The tab that is in sight. */
export const frontOf = (all: readonly Open[]): Open | undefined => tabsIn(all).reduce<Open | undefined>((front, box) => front && (front.seen ?? 0) > (box.seen ?? 0) ? front : box, undefined);
/** Folder above keeps the last slash. A hidden tab may also name the folder that is pinned beside it. */
export function visibleFolder(all: readonly Open[], target: Place): Open | undefined {
  const front = frontOf(all), path = (at: string): string => bare(decodeURIComponent(thingAt(at).slice("file/".length)));
  const folder = path(target.at);
  return all.find((box) => (box === front || box.pinned) && box.pane === target.pane && box.at.startsWith("file/") && path(box.at) === folder);
}
/** The boxes with `id` in sight. */
export function withFront(all: readonly Open[], id: number): readonly Open[] {
  const box = all.find((box) => box.id === id);
  return !box || !isFile(box) || box.pinned || frontOf(all) === box ? all : all.map((one) => one === box ? { ...one, seen: laterThan(all) } : one);
}
const laterThan = (all: readonly Open[]): number => Math.max(0, ...all.map(({ seen = 0 }) => seen)) + 1;
/** The file, whichever line of it. */
const fileAt = (at: string): string => { const thing = thingAt(at); return thing.startsWith("file/") ? placed(decodeURIComponent(thing)).path : thing; };

/**
 * The boxes once `place` is open: where it stands already; a file in a tab of its own; a page or a helper in the place of
 * the one before it, which is the one the click came from (`from`) before the last. One that is pinned or being edited
 * (`busy`) keeps what it shows. A web page is not pinned any more, though one may be kept so from before.
 */
export function withOpen(all: readonly Open[], { pane, at }: Place, { from, busy = [], instead = false, within = false }: { from?: number | undefined; busy?: readonly number[]; /** The other face of what it shows: no step to go back to. */ instead?: boolean; /** The same list one folder on: it stays in its box, and one can go back. */ within?: boolean } = {}): readonly Open[] {
  const place = { pane, at }, there = all.find((box) => same(box, place));
  // where it found nothing it looks again for the name that was pressed now
  if (there) return withFront(at.includes(";") && there.at !== at ? all.map((box) => box === there ? { ...box, at } : box) : all, there.id);
  const free = all.filter((box) => !(box.pinned && kindOf(box) !== "web") && !busy.includes(box.id)), file = isFile(place);
  const isIt = (box: Open): boolean => !box.pinned && box.pane === pane && fileAt(box.at) === fileAt(at), open = file ? all.find(isIt) : undefined;
  // whoever writes in it goes on, wherever the link leads in it
  if (open && busy.includes(open.id)) return withFront(all, open.id);
  const own = free.filter((box) => file ? isFile(box) : kindOf(box) === kindOf(place)), came = own.find(({ id }) => id === from);
  const into = file ? open ?? (instead || within ? came : undefined) : came ?? own.at(-1);
  if (into) return withFront(all.map((box) => box === into ? { ...box, ...place, was: instead ? box.was : [...box.was, { pane: box.pane, at: box.at }].slice(-20) } : box), into.id);
  const id = Math.max(0, ...all.map(({ id }) => id)) + 1, tabs = tabsIn(all);
  const [last] = !file || tabs.length < MOST_TABS ? [] : tabs.filter((box) => !busy.includes(box.id)).sort((one, other) => (one.seen ?? 0) - (other.seen ?? 0));
  return [...last ? all.filter((box) => box !== last) : all, { ...place, id, was: [], ...file && { seen: laterThan(all) } }];
}

/** The boxes once the page in the browser of the PC has come beside its `pane` without a press: only one of such a page that `yields` makes room, to which one can go back. */
export const withPage = (all: readonly Open[], pane: string, yields: (box: Open) => boolean): readonly Open[] =>
  withOpen(all, { pane, at: BROWSER }, { busy: all.flatMap((box) => box.at === BROWSER && yields(box) ? [] : [box.id]) });
/** Brings it there in the workspace `home` of the PC at `address`. One stays that a person has, or may have as nobody knows yet, with what they send there; so does the box that has the keyboard. */
export function bringPage(address: string, home: string, pane: string): void {
  const used = document.activeElement?.closest<HTMLElement>("[data-box]")?.dataset["box"];
  change(home, (all) => withPage(all, pane, (box) => String(box.id) !== used && pageAt(`${address}|${box.pane}`)?.taken === false), (all) => withPage(all, pane, () => false));
  opened(home, { pane, at: BROWSER });
}

/** By its workspace and its number, from where a box was opened last. What has left the page is not held: with it all would stay that it stood in. */
const openers = new Map<string, WeakRef<HTMLElement>>();
function keep(from: Element | null | undefined, home: string, place: Place): void {
  const id = boxesOf(home).find((box) => same(box, place))?.id;
  // who goes from one thing to the next in it goes back to where it was opened from
  if (id === undefined || from?.closest(`[data-box="${id}"]`)) return;
  if (from && from !== document.body) openers.set(`${home} ${id}`, new WeakRef(from as HTMLElement)); else openers.delete(`${home} ${id}`);
}
/** Keeps that of what shows `place`: the link that was pressed, or its menu's button. Where there was none, or it was made for that press alone, as for a name in a terminal, it is what had the keyboard. */
export function opened(home: string, place: Place, link: Element | null = null): void {
  const menu = (link ?? document.activeElement)?.closest("[role=menu]");
  keep(menu ? document.getElementById(menu.getAttribute("aria-labelledby") ?? "") : link?.isConnected ? link : document.activeElement, home, place);
}
/** The box `id` turned out to show `place`. Another one that did so already is the only one now, and was opened again from where this one was. */
export const found = (home: string, id: number, place: Place): void => keep(openers.get(`${home} ${id}`)?.deref(), home, place);
/** Gives the keyboard back there once the box is closed; or, where that is gone or out of sight, to the tab that has come in its place. No field gets it by itself on a device for fingers: that would bring up the keyboard on its screen. */
export function goBack(home: string, id: number): void {
  const from = openers.get(`${home} ${id}`)?.deref();
  if (!matchMedia("(pointer: coarse)").matches || !from?.matches("input, textarea")) from?.focus({ preventScroll: true });
  if (!from || document.activeElement !== from) document.querySelector<HTMLElement>(`[data-box="${frontOf(boxesOf(home))?.id}"] [aria-current]`)?.focus({ preventScroll: true });
}

/** The link outside of all boxes that was pressed last to open one, until that is there: whoever has gone nowhere else since goes on in it. */
let pressed: { link: Element; box: number } | null = null;
/** Whether that was the box in which `part` stands. */
export function wasOpened(part: Element): boolean {
  const from = pressed, { activeElement: at } = document;
  if (!from || part.closest<HTMLElement>("[data-box]")?.dataset["box"] !== String(from.box)) return false;
  pressed = null;
  return at === null || at === document.body || at === from.link;
}
/** Opens in the workspace `home` what a link there leads to. `busy`: the boxes that somebody writes in. `large`: it is a file, and goes on the whole page. */
export function openBy(link: HTMLElement, pc: PcView, home: string, { pane, at }: Place, busy: Iterable<number>, large: boolean): void {
  const of = paneOf(pc, pane), to = { pane, at: of ? fixed(of, at) : at }, from = link.closest<HTMLElement>("[data-box]")?.dataset["box"];
  const instead = link.dataset["replace"] !== undefined, within = link.dataset["within"] !== undefined;
  if (large && !instead && !within) return go(`${HOME}${pc.address}/${to.at}`);
  change(home, (all) => {
    const then = withOpen(all, to, { from: from === undefined ? undefined : Number(from), busy: [...busy], instead, within }), id = then.find((box) => same(box, to))?.id;
    if (from === undefined) pressed = id === undefined ? null : { link, box: id };
    return then;
  });
  opened(home, to, link);
}
/** Opens it beside its pane, in the workspace `home`, and goes there. */
export function toSide(pc: PcView, home: string, place: Place): void { change(home, (all) => withOpen(all, place)); opened(home, place); go(linkTo(pc, place.pane), true); }
