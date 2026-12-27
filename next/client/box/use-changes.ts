import { useEffect, useState } from "react";
import type { Changes, Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { changesOf, lostBy } from "./first.ts";

/** What changed in the pane's repository, compared as `of` says and read with each number in `reads`, looked at anew when a turn ends and now and then during one. Null until it is known. Panes in one folder have the same, so that what is known stays in sight on the way from one to the other. */
export function useChanges(pc: PcView | undefined, pane: Pane | undefined, how: string, reads = 0): Changes | { why: string } | null {
  const of = `${pc?.address}|${pane?.folder}|${how}`, [found, setFound] = useState<{ of: string; changes: Changes | { why: string } } | null>(null);
  useEffect(() => {
    if (!pc || !pane) return;
    let closed = false, asked: AbortController, timer: ReturnType<typeof setTimeout>;
    // the next one waits for this one, as a large repository may take longer than the time between them
    const look = async (): Promise<void> => {
      asked = new AbortController();
      timer = setTimeout(() => asked.abort(), 90_000);
      const changes = await changesOf(pc.address, pane.id, how, asked.signal).catch(() => null);
      if (closed) return;
      setFound((before) => changes ? { of, changes } : before?.of === of && "files" in before.changes ? before : { of, changes: { why: lostBy(pc) } });
      later();
    };
    const later = (): void => { clearTimeout(timer); if (pane.status === "working") timer = setTimeout(() => { if (document.hidden) later(); else void look(); }, 15_000); };
    void look();
    return () => { closed = true; asked.abort(); clearTimeout(timer); };
  }, [of, reads, pane?.id, pane?.status, pc?.connection === "live"]);
  return found?.of === of ? found.changes : null;
}
