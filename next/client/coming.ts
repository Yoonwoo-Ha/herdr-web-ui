import { useSyncExternalStore } from "react";
import { type Drafts, isSame } from "./drafts.ts";
import { labelled } from "./labels-files.ts";
import { isHeic, photo } from "./photo.ts";
import { afresh, whole } from "./whole.ts";

/** A file that somebody chose for the box of a pane, until it stands there. `failed`: since when it is known that it cannot be read. `plain`: it is a photo that goes with the place it was taken at. */
export interface Coming { readonly file: File; readonly read?: File; readonly failed?: number; readonly plain?: boolean }
interface One extends Coming { readonly put: (files: readonly File[]) => void; /** Nobody waits for it any more. */ readonly left: Promise<void>; readonly leave: () => void }
/** `waits`: the message of the box goes once they are read. */
interface Box { readonly files: readonly One[]; readonly waits: "goes" | "held" | false }
const NONE: Box = { files: [], waits: false };
/** By `address|pane`, in the order in which they were chosen. */
const all = new Map<string, Box>(), wishes = new Map<string, { stop: () => void; go: () => void }>(), busy = new Set<string>(), readers = new Set<() => void>();
const of = (pane: string): Box => all.get(pane) ?? NONE;
const change = (pane: string, how: Partial<Box>): void => { all.set(pane, { ...of(pane), ...how }); for (const changed of readers) changed(); };
const subscribe = (changed: () => void): (() => void) => { readers.add(changed); return () => { readers.delete(changed); }; };
export const useComing = (pane: string): Box => useSyncExternalStore(subscribe, () => of(pane));
const isComing = (pane: string): boolean => of(pane).files.some(({ failed }) => failed === undefined);
export const isReading = ({ read, failed }: Coming): boolean => !read && failed === undefined;

/**
 * Puts `files` into the box once their bytes are in this page. What hands them out, as a phone's gallery, may sleep or be
 * gone by the time they are sent: nobody could read them any more, and the browser would wait for it without an end.
 * `into` puts them where somebody chose them, and says false where that box is not there any more: then they come behind its words.
 */
export function attach(drafts: Drafts, pane: string, files: readonly File[], into: (files: readonly File[]) => boolean): void {
  if (files.length === 0) return;
  const late = drafts.late(pane), stays = drafts.stays(pane), put = (files: readonly File[]): void => { if (!stays() || !into(files)) late(stays() && drafts.of(pane).to !== undefined ? /* an answer stays one */ { text: "", files } : labelled(files)); };
  afresh();
  drafts.comes = isComing;
  change(pane, { files: [...of(pane).files, ...files.map((file): One => { let leave = (): void => {}; const left = new Promise<void>((resolve) => { leave = resolve; }); return { file, put, left, leave }; })] });
  // whoever adds one has not finished, as whoever writes on
  end(pane);
  if (!busy.has(pane)) void readAll(pane);
}

/** One after the other, as all at once may be too much for a phone; and into the box together, which is written down anew with each of them. */
async function readAll(pane: string): Promise<void> {
  busy.add(pane);
  for (let one: One | undefined; (one = of(pane).files.find(isReading));) {
    const { file, left } = one, how = await Promise.race([left, whole(file).then(async (read) => ({ read, plain: isHeic(read) && await photo(read) === read })).catch(() => ({ failed: Date.now() }))]);
    change(pane, { files: of(pane).files.map((other) => other.file === file ? { ...other, ...how } : other) });
  }
  busy.delete(pane);
  const { files } = of(pane), ready = files.filter(({ read }) => read), wish = wishes.get(pane);
  // what comes into the box now is what it waited for
  end(pane);
  change(pane, { files: files.filter(({ failed }) => failed) });
  for (const put of new Set(ready.map(({ put }) => put))) put(ready.flatMap((one) => one.put === put && one.read ? [one.read] : []));
  // the box tells of such a photo before it goes
  if (!ready.some(({ plain }) => plain)) wish?.go();
}

/** Without one of them, for which nobody waits then. */
export function drop(pane: string, file: File): void {
  const { files } = of(pane);
  for (const one of files) if (one.file === file) one.leave();
  change(pane, { files: files.filter((one) => one.file !== file) });
}
/** So long somebody sees what stays behind before a press on Send says that they know. */
const SEEN_MS = 1_000;
export const pass = (pane: string): void => change(pane, { files: of(pane).files.filter(({ failed }) => failed === undefined || Date.now() - failed < SEEN_MS) });

function end(pane: string): void {
  wishes.get(pane)?.stop();
  if (wishes.delete(pane)) change(pane, { waits: false });
}
/** Has `go` send what is in the box once all is read, wherever somebody is by then; but not once anything else came into it. */
export function sendOnceRead(drafts: Drafts, pane: string, go: () => void, holds = false): void {
  const before = drafts.of(pane);
  end(pane);
  // they came into the box between the press and this
  if (!busy.has(pane)) return go();
  wishes.set(pane, { stop: drafts.subscribe(() => { if (!isSame(drafts.of(pane), before)) end(pane); }), go: () => { if (!drafts.leaves) go(); } });
  change(pane, { waits: holds ? "held" : "goes" });
}
