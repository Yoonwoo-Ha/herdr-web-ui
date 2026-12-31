import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { use } from "../used.ts";
import type { Heading } from "./reading.ts";
import { t } from "./words.ts";

/** Whoever reads is at the last heading that has come this near to the upper edge. */
const LINE = 32;
/** The headings of a text beside it, where there is room; the one somebody is at is marked. `drawn` is another one when more of the text is there. */
export function Contents({ headings, scroller, drawn, goTo }: { headings: readonly Heading[]; scroller: RefObject<HTMLElement | null>; drawn: unknown; goTo: (at: number) => void }) {
  const list = useRef<HTMLElement>(null), [now, setNow] = useState(-1), /** One that was pressed near the end cannot come up to the edge, and is the one all the same until somebody goes on. */ pressed = useRef<{ at: number; top: number; of: readonly Heading[] } | null>(null);
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    let frame = 0;
    const look = (): void => {
      frame = 0;
      // those of a text that was read anew have other numbers
      if (pressed.current?.of === headings && Math.abs(box.scrollTop - pressed.current.top) < 1) return setNow(pressed.current.at);
      pressed.current = null;
      const { top } = box.getBoundingClientRect(), isEnd = box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
      const above = [...box.querySelectorAll<HTMLElement>("[data-at]")].filter((one) => !one.closest("[data-was]") && one.getBoundingClientRect().top - top <= (isEnd ? box.clientHeight : LINE));
      setNow(Number(above.at(-1)?.dataset["at"] ?? headings[0]?.at));
    };
    const soon = (): void => { frame ||= requestAnimationFrame(look); };
    look();
    box.addEventListener("scroll", soon, { passive: true });
    return () => { box.removeEventListener("scroll", soon); cancelAnimationFrame(frame); };
  }, [headings, drawn]);
  useLayoutEffect(() => {
    const row = list.current!.querySelector<HTMLElement>("[aria-current]");
    if (row) list.current!.scrollTop = row.offsetTop - (list.current!.clientHeight - row.offsetHeight) / 2;
  }, [now]);
  return <nav ref={list} aria-label={t.contents} className="relative w-56 flex-none overflow-y-auto overscroll-contain border-l border-hair px-2 py-3 text-sm"><ol>{headings.map(({ at, depth, text }) => <li key={at}>
    <button type="button" {...use("file_contents")} className="min-h-7 w-full rounded-md py-1 pr-2 text-left leading-snug text-dim wrap-anywhere hover:bg-hover aria-[current]:bg-row aria-[current]:text-strong touch:min-h-11" style={{ paddingLeft: `${.5 + depth * .75}rem` }} aria-current={at === now ? "location" : undefined}
      onClick={() => { goTo(at); pressed.current = { at, top: scroller.current!.scrollTop, of: headings }; setNow(at); }}>{text}</button></li>)}</ol></nav>;
}
