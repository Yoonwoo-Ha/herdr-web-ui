import { useSyncExternalStore } from "react";
import type { PcLinksRead } from "./pcLinksCache.ts";

/**
 * The PCs one of your PCs reaches over a live link right now, as the page's live reads of each On PC's pc-links found
 * (usePcLinks, mounted once by PagePcs while the page is shown): positive evidence that PC is up, which every row of it
 * reads, never the reverse. A cached or dimmed answer adds nothing, and nothing is kept once the reader is gone.
 */
const readers = new Map<object, readonly string[]>();
const hearers = new Set<() => void>();
let reached: ReadonlySet<string> = new Set();

export function reportReached(reader: object, ids: readonly string[] | null): void {
  if (ids === null || ids.length === 0) readers.delete(reader);
  else readers.set(reader, ids);
  const next = new Set([...readers.values()].flat());
  if (next.size === reached.size && [...next].every(id => reached.has(id))) return;
  reached = next;
  for (const heard of [...hearers]) heard();
}

const subscribe = (heard: () => void) => {
  hearers.add(heard);
  return () => { hearers.delete(heard); };
};

export function useReachedPcs(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => reached);
}

const NOTHING_READ: PcLinksRead = { byPc: new Map(), connectedDevices: new Set(), deviceDays: new Map() };
let read: PcLinksRead = NOTHING_READ;

/** The page's one read of every On PC's answer (PagePcs' reader), which the map draws its satellites and dots from. */
export function reportRead(next: PcLinksRead | null): void {
  const value = next ?? NOTHING_READ;
  if (value === read) return;
  read = value;
  for (const heard of [...hearers]) heard();
}

export function usePageLinksRead(): PcLinksRead {
  return useSyncExternalStore(subscribe, () => read);
}
