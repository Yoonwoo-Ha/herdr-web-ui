import { useEffect, useRef } from "react";
import { cover, isLeaving, isOver, overlays, uncover } from "./go.ts";
import { useNarrow } from "./parts.tsx";
import { touch } from "./settings.ts";

/** What lies over the screen, each with what closes it; the last one opened is the last. */
interface Over { close: () => void | false; /** It covers nothing. */ beside: boolean; gone?: true }
const lies: Over[] = [];
let due: ReturnType<typeof setTimeout> | undefined;
/** Places are on their way out whose things have gone already. */
let mine = false;

/** Each has a place in the browser's history, which a phone's back takes away. On the way to another one it waits until that is there. */
function take(): void { while (!isLeaving() && overlays() < lies.length) cover(); }
/** They are given back a moment later: what comes instead of another one, as a question after a menu, takes over its place, and a link in it leads on by itself. */
function settle(): void {
  clearTimeout(due);
  due = setTimeout(() => {
    take();
    if (isLeaving() || overlays() === lies.length) return;
    mine = true;
    uncover(overlays() - lies.length);
  });
}
/** It keeps lying there, and gets its place again with the next press: a browser passes by a whole page that makes one without. */
const stays = (one: Over): void => addEventListener("click", () => { if (!one.gone) { lies.push(one); take(); } }, { capture: true, once: true });
addEventListener("popstate", () => {
  // what has come meanwhile is not what goes with them
  if (!mine) for (const one of lies.splice(overlays()).reverse()) if (one.close() === false) stays(one);
  mine = false;
  settle();
});
// a page that is loaded again has the places and nothing that lies there
settle();

/** Closes what was opened last, and says whether anything lay there. */
export function closeLast(): boolean {
  const last = lies.at(-1);
  last?.close();
  return last !== undefined;
}

/** Whether any of them covers the screen, or the settings or new work do. */
export const isCovered = (): boolean => isOver() || overlays() > lies.filter(({ beside }) => beside).length;

/** Whether there is a way back at hand that everybody uses: that of a phone or a tablet. */
export const handy = (): boolean => touch || matchMedia("(max-width: 768px)").matches;

/** For what somebody asked for and what is `awaited`, as its part is still on its way: a phone's back calls it off, and it gets this place once it is here. Without one the back leads out of the screen. A window may cross the width of a phone meanwhile, and nothing else draws anew then. */
export function useBackMeanwhile(off: () => void, awaited: boolean): void {
  const narrow = useNarrow();
  useBack(off, awaited && (touch || narrow));
}

/** For what lies over a screen: a phone's back closes it, and the last one opened first. `close` says false where it stays for now. `on`: whether it lies there, and does so. `beside`: next to what is read, and not over it. */
export function useBack(close: () => void | false, on = true, beside = false): void {
  const now = useRef(close);
  now.current = close;
  useEffect(() => {
    if (!on) return;
    const own: Over = { close: () => now.current(), beside };
    lies.push(own);
    take();
    return () => {
      own.gone = true;
      const at = lies.indexOf(own);
      if (at >= 0) lies.splice(at, 1);
      settle();
    };
  }, [on, beside]);
}
