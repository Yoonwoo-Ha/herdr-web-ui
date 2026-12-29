import { useSyncExternalStore } from "react";
import { recall } from "../remember.ts";
import { HOME } from "../way.ts";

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
/** By its PC's address and its pane, what is only shown in a box around the tab; undefined for any other box. */
export function agentAt(at: string): { address: string; pane: string } | undefined {
  const [kind, name] = at.split("/"), key = kind === "agent" ? decodeURIComponent(name!) : "", end = key.lastIndexOf("|");
  return end < 0 ? undefined : { address: key.slice(0, end), pane: key.slice(end + 1) };
}

/** The saved width of the pane beside its boxes, and the boxes of each workspace, on this device: the one that was changed last is last. */
export const BOX_SIZE = "ovis:next-beside-boxes";
/** How wide the boxes are in the `room` they share with their pane, where that one was given `size` pixels: as much as it, until somebody draws the line between them. */
export const boxWidth = (size: number | null, room = "100%"): string => size === null ? `calc(${room} / 2)` : `clamp(${room} / 4, ${room} - ${size}px, ${room} * .75)`;
/** What is only shown is written down by itself: an older page in another window takes it for something else, and would write the boxes down without it. */
export const SHOWN = "ovis:next-boxes-agents";
export const KEPT = "ovis:next-boxes";
const NONE: readonly Open[] = [];
const changed = new Set<() => void>();
const isPlace = (value: unknown): value is Place => typeof (value as Place | null)?.at === "string" && typeof (value as Place).pane === "string";
/** `face` was the other face of the pane, for a day: it is no box any more. */
const isOpen = (value: unknown): value is Open => isPlace(value) && value.at !== "face" && typeof (value as Open).id === "number" && Array.isArray((value as Open).was) && (value as Open).was.every(isPlace);

/** What is written down, which another window may have changed since. */
export function written(key: string): Map<string, readonly Open[]> {
  try {
    const all: unknown = JSON.parse(recall(key) ?? "[]");
    return new Map((Array.isArray(all) ? all as [string, unknown][] : []).flatMap((entry) => Array.isArray(entry) && Array.isArray(entry[1]) ? [[String(entry[0]), entry[1].filter(isOpen)] as const] : []));
  } catch { return new Map(); }
}
const now = new Map([KEPT, SHOWN].map((key) => [key, written(key)] as const));
// another window shows something there, or no more
globalThis.addEventListener?.("storage", ({ key }: StorageEventInit) => { if (key !== SHOWN) return; now.set(key, written(key)); for (const tell of changed) tell(); });

/** The boxes of a workspace, or with `SHOWN` what is only shown there. To change them is for change.ts, which comes later: it writes them down too. */
export const boxesOf = (workspace: string, key = KEPT): readonly Open[] => now.get(key)!.get(workspace) ?? NONE;
export function put(workspace: string, boxes: readonly Open[], key = KEPT): void { now.get(key)!.set(workspace, boxes); for (const tell of changed) tell(); }
const subscribe = (tell: () => void): (() => void) => { changed.add(tell); return () => { changed.delete(tell); }; };
export const useOpen = (workspace: string, key?: string): readonly Open[] => useSyncExternalStore(subscribe, () => boxesOf(workspace, key));
