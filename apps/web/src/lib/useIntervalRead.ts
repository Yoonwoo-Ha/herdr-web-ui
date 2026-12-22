import { useEffect, useRef } from "react";
import { usePageVisible } from "./visibility.ts";

/**
 * Reads the host every `everyMs` while `read` is given and the page shows: at once, on each turn, at once when the page
 * shows again, and at once when `again` changes. A turn does not wait for a read still out, so one that never ends stops
 * nothing; an answer older than one already taken is dropped, and so is one that comes after the reads ended (`signal`
 * aborts then). A read that fails leaves things as they are. For a pause counted from the answer: useServerStatus.
 */
export function useIntervalRead<T>(read: ((signal: AbortSignal) => Promise<T>) | null, everyMs: number, onAnswer: (answer: T) => void, again?: unknown): void {
  const latest = useRef({ read, onAnswer });
  latest.current = { read, onAnswer };
  const reading = usePageVisible() && read !== null;
  useEffect(() => {
    if (!reading) return;
    const ended = new AbortController();
    let issued = 0;
    let taken = 0;
    const ask = (): void => {
      const seq = ++issued;
      latest.current.read?.(ended.signal).then((answer) => {
        if (ended.signal.aborted || seq < taken) return;
        taken = seq;
        latest.current.onAnswer(answer);
      }, () => undefined);
    };
    ask();
    const timer = window.setInterval(ask, everyMs);
    return () => { window.clearInterval(timer); ended.abort(); };
  }, [reading, everyMs, again]);
}
