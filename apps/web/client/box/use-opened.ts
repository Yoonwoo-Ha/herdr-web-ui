import { useEffect, useRef, useState } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { lostBy } from "./first.ts";
import { type Opened, read } from "./read.ts";

const EVERY_MS = 5_000, MOST_MS = 60_000;
/** A text of which only a part is shown would come anew each time a log grows: it does when somebody asks for it. */
const isPart = (opened: Opened): boolean => opened.kind === "text" && opened.of !== undefined;

/**
 * What stands at `path`, null until that is known; null as `path` reads nothing. An agent's work is on the disk when its
 * turn ends, so it is read again then, and with each number in `reads`. A plain terminal says of nothing that it is done:
 * so it is read when somebody comes back to the window too, and a folder every few seconds while they see it. The PC
 * answers those with a word where nothing is new. What it gave no answer to leaves what is shown, and is asked for again.
 */
export function useOpened(pc: PcView, pane: Pane, path: string | null, reads: number, named?: string): [Opened | null, (opened: Opened | null) => void] {
  const [opened, setOpened] = useState<Opened | null>(null), now = useRef({ opened, named }), last = useRef({ reads, folder: pane.folder, /** A folder stood here that has a tag: an older PC would send all of one each time. */ asks: false });
  now.current = { opened, named };
  useEffect(() => {
    if (path === null) return;
    const over = new AbortController(), { signal } = over, seen = now.current.opened, asked = last.current.reads !== reads;
    let timer: ReturnType<typeof setTimeout>, reading = false, /** So long until it is asked again for what it gave no answer to, and longer each time; 0: it gave one. */ pause = 0;
    const look = async (): Promise<void> => {
      if (reading || signal.aborted) return;
      reading = true;
      clearTimeout(timer);
      // whether it may be edited goes with the pane's folder, of which its tag says nothing
      // The folder tag covers names only. An explicit refresh also asks for the current file sizes.
      const { opened: before, named } = now.current, anew = last.current.folder !== pane.folder || (before?.kind === "folder" && last.current.reads !== reads);
      let answered = true;
      const found = await read(pc.address, pane.id, path, { signal, named, before, anew }).catch((error: unknown): Opened => {
        answered = false;
        const why = lostBy(pc, error);
        return before && !(before.kind === "none" && before.why !== why && /^(?:connection|failed)$/.test(before.why)) ? before : { kind: "none", why };
      });
      reading = false;
      if (signal.aborted) return;
      // what somebody asked for and did not get is asked for again
      if (answered) last.current.reads = reads;
      if (found !== before) last.current.folder = pane.folder;
      if (found.kind !== "none") last.current.asks = found.kind === "folder" && found.tag !== "";
      // what was saved meanwhile is newer than this answer
      setOpened((now) => now === before ? found : now);
      pause = answered || pc.connection !== "live" ? 0 : Math.min(2 * pause || EVERY_MS, MOST_MS);
      later();
    };
    const back = (): void => { const { opened } = now.current; if (!document.hidden && !(opened && isPart(opened))) void look(); };
    // one that is gone may be made anew in a moment, as by a build
    const later = (): void => { timer = setTimeout(() => { if ((pause || last.current.asks) && !document.hidden) void look(); else later(); }, pause || EVERY_MS); };
    if (!seen || asked) void look(); else back();
    addEventListener("focus", back, { signal });
    document.addEventListener("visibilitychange", back, { signal });
    return () => { over.abort(); clearTimeout(timer); };
  }, [pc.address, pane.id, pane.folder, path, pane.status === "working", pc.connection === "live", reads]);
  return [opened, setOpened];
}
