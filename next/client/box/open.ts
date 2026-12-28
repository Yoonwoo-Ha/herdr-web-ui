import { useSyncExternalStore } from "react";
import { recall, remember } from "../remember.ts";
import { HOME } from "../way.ts";
import { placed } from "./first.ts";

/**
 * What a box shows: the end of its address (`file/…`, `changes`, `web/…`, `helper/…`), of the pane it was opened from.
 * Behind a `;` stands how a text wrote the name of the file.
 */
export interface Place { pane: string; at: string; /** Of an agent: the run of its PC then, whose panes get their ids anew in the next. */ run?: string | undefined }
/** What stands for a page in an address where none is named: a computer shows the one in the browser of the PC there, and any other device asks which one. */
export const NO_PAGE = "-", BROWSER = `web/${NO_PAGE}`;
/** Where the browser of a PC is to go as its box comes, by `address|pane`: somebody asked for it in the box before that. */
export const wanted = new Map<string, string>();
/** A box beside a pane, or one around the tab in front with what is only shown there, on a PC. `was`: what stood in it before, the last one last. `seen`: the higher, the later it was looked at. */
export interface Open extends Place { id: number; pinned?: boolean; seen?: number; was: readonly Place[]; /** Of what is only shown: how all of that stands around the tab (tiles/record.ts). */ around?: unknown }

const BOX = /^((?:\/pc\/[^/]+)*)\/pane\/([^/]+)\/(file\/[^/]+|changes|web\/[^/]+|helper\/[^/]+)$/;
/** The box an address leads to, and the address of its PC. */
export function placeOf(path: string): Place & { pc: string } | null {
  const [, pc, pane, at] = path.startsWith(HOME) && BOX.exec(path.slice(HOME.length)) || [];
  return pane === undefined ? null : { pc: pc!, pane: decodeURIComponent(pane), at: at! };
}

/** What it shows, however it was named. */
export const thingAt = (at: string): string => at.split(";")[0]!;
export const same = (one: Place, other: Place): boolean => thingAt(one.at) === thingAt(other.at) && one.pane === other.pane;
export const kindOf = ({ at }: Place): string => at.split("/")[0]!;
/** A file, a folder or what changed: each has a box of its own, and those that nobody pinned stand in one place, as tabs. */
export const isFile = ({ at }: Place): boolean => at === "changes" || at.startsWith("file/");
/** As many tabs stand there at most: one more takes the place of the one looked at longest ago. */
const MOST_TABS = 8;
export const tabsIn = (all: readonly Open[]): readonly Open[] => all.filter((box) => isFile(box) && !box.pinned);
/** The tab that is in sight. */
export const frontOf = (all: readonly Open[]): Open | undefined => tabsIn(all).reduce<Open | undefined>((front, box) => front && (front.seen ?? 0) > (box.seen ?? 0) ? front : box, undefined);
/** The boxes with `id` in sight. */
export function withFront(all: readonly Open[], id: number): readonly Open[] {
  const box = all.find((box) => box.id === id);
  return !box || !isFile(box) || box.pinned || frontOf(all) === box ? all : all.map((one) => one === box ? { ...one, seen: laterThan(all) } : one);
}
/** By its PC's address and its pane, what is only shown in a box around the tab; undefined for any other box. */
export function agentAt(at: string): { address: string; pane: string } | undefined {
  const [kind, name] = at.split("/"), key = kind === "agent" ? decodeURIComponent(name!) : "", end = key.lastIndexOf("|");
  return end < 0 ? undefined : { address: key.slice(0, end), pane: key.slice(end + 1) };
}
const laterThan = (all: readonly Open[]): number => Math.max(0, ...all.map(({ seen = 0 }) => seen)) + 1;
/** The file, whichever line of it. */
const fileAt = (at: string): string => { const thing = thingAt(at); return thing.startsWith("file/") ? placed(decodeURIComponent(thing)).path : thing; };

/**
 * The boxes once `place` is open: where it stands already; a file in a tab of its own; a page or a helper in the place of
 * the one before it, which is the one the click came from (`from`) before the last. One that is pinned or being edited
 * (`busy`) keeps what it shows.
 */
export function withOpen(all: readonly Open[], { pane, at }: Place, { from, busy = [], instead = false, within = false }: { from?: number | undefined; busy?: readonly number[]; /** The other face of what it shows: no step to go back to. */ instead?: boolean; /** The same list one folder on: it stays in its box, and one can go back. */ within?: boolean } = {}): readonly Open[] {
  const place = { pane, at }, there = all.find((box) => same(box, place));
  // where it found nothing it looks again for the name that was pressed now
  if (there) return withFront(at.includes(";") && there.at !== at ? all.map((box) => box === there ? { ...box, at } : box) : all, there.id);
  const free = all.filter((box) => !box.pinned && !busy.includes(box.id)), file = isFile(place);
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

/** The saved width of the pane beside its boxes, and the boxes of each workspace, on this device: the one that was changed last is last. */
export const BOX_SIZE = "ovis:next-beside-boxes";
/** How wide the boxes are in the `room` they share with their pane, where that one was given `size` pixels: as much as it, until somebody draws the line between them. */
export const boxWidth = (size: number | null, room = "100%"): string => size === null ? `calc(${room} / 2)` : `clamp(${room} / 4, ${room} - ${size}px, ${room} * .75)`;
/** The link outside of all boxes that was pressed last to open one, until that is there: whoever has gone nowhere else since goes on in it. */
let pressed: { link: Element; box: number } | null = null;
export const opens = (link: Element, box: number | undefined): void => { pressed = box === undefined ? null : { link, box }; };
/** Whether that was the box in which `part` stands. */
export function wasOpened(part: Element): boolean {
  const from = pressed, { activeElement: at } = document;
  if (!from || part.closest<HTMLElement>("[data-box]")?.dataset["box"] !== String(from.box)) return false;
  pressed = null;
  return at === null || at === document.body || at === from.link;
}
/** What is only shown is written down by itself: an older page in another window takes it for something else, and would write the boxes down without it. */
export const SHOWN = "ovis:next-boxes-agents";
const KEPT = "ovis:next-boxes", MOST = 50;
const NONE: readonly Open[] = [];
const changed = new Set<() => void>();
const isPlace = (value: unknown): value is Place => typeof (value as Place | null)?.at === "string" && typeof (value as Place).pane === "string";
/** `face` was the other face of the pane, for a day: it is no box any more. */
const isOpen = (value: unknown): value is Open => isPlace(value) && value.at !== "face" && typeof (value as Open).id === "number" && Array.isArray((value as Open).was) && (value as Open).was.every(isPlace);

function written(key: string): Map<string, readonly Open[]> {
  try {
    const all: unknown = JSON.parse(recall(key) ?? "[]");
    return new Map((Array.isArray(all) ? all as [string, unknown][] : []).flatMap((entry) => Array.isArray(entry) && Array.isArray(entry[1]) ? [[String(entry[0]), entry[1].filter(isOpen)] as const] : []));
  } catch { return new Map(); }
}
const now = new Map([KEPT, SHOWN].map((key) => [key, written(key)] as const));
// another window shows something there, or no more
globalThis.addEventListener?.("storage", ({ key }: StorageEventInit) => { if (key !== SHOWN) return; now.set(key, written(key)); for (const tell of changed) tell(); });

/** Changes the boxes of a `workspace`, or with `SHOWN` what is only shown there. */
export function change(workspace: string, how: (all: readonly Open[]) => readonly Open[], key = KEPT): void {
  const all = now.get(key)!, before = all.get(workspace) ?? NONE, after = how(before);
  if (after === before) return;
  all.set(workspace, after);
  // another tab may have written those of other workspaces since
  const kept = written(key);
  kept.delete(workspace);
  if (after.length > 0) kept.set(workspace, after);
  remember(key, JSON.stringify([...kept].slice(-MOST)));
  for (const tell of changed) tell();
}
const subscribe = (tell: () => void): (() => void) => { changed.add(tell); return () => { changed.delete(tell); }; };
export const useOpen = (workspace: string, key = KEPT): readonly Open[] => useSyncExternalStore(subscribe, () => now.get(key)!.get(workspace) ?? NONE);
