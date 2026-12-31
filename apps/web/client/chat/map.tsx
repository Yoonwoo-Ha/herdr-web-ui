import { type KeyboardEvent, memo, type RefObject, useEffect, useMemo, useState } from "react";
import { shows, used } from "../used.ts";
import { language } from "../words.ts";
import type { Row } from "./rows.ts";
import { GAP, highOf, ticksIn, tickOf } from "./ticks.ts";

const WORDS = {
  en: { map: "Your messages", to: (n: number) => `Go to message ${n}` }, ko: { map: "내가 보낸 메시지", to: (n: number) => `${n}번째 메시지로 이동` },
  ja: { map: "自分のメッセージ", to: (n: number) => `${n} 件目のメッセージへ移動` }, zh: { map: "我的消息", to: (n: number) => `转到第 ${n} 条消息` },
}[language];

/** So much is left above and below it, which what it says of a message needs too, and so much stands free beside the chat's words where there is one. */
const AROUND = 192, BESIDE = 32;
/** What begins higher than this below the upper edge is read, also what a tick has led to (`UPPER` in scroll.ts). And farther than any chat is high. */
const READ = 120, FAR = 10_000_000;
/** Its ticks are too small for a finger. */
const fine = matchMedia("(pointer: fine)");

const idOf = (row: Element): string => (row as HTMLElement).dataset["id"] ?? "";
interface Of { /** What a person said in it. */ messages: readonly Row[]; /** The words of one, as far as two short lines have room for them. Told by the chat: with a part of that in here the page would have to know one file more from the start. */ words: (row: Row) => string; /** From which row on it is drawn. */ first: number; atEnd: boolean; scroller: RefObject<HTMLElement | null>; content: RefObject<HTMLElement | null>; go: (row: string) => void }
/** Beside a chat a line for each thing that a person said in it: where one reads, and the way to another. */
export const ChatMap = memo(function ChatMap({ messages, words: wordsOf, first, atEnd, scroller, content, go }: Of) {
  const [room, setRoom] = useState(0), [read, setRead] = useState(-1), [over, setOver] = useState<number | null>(null), [focus, setFocus] = useState<number | null>(null);
  useEffect(() => {
    const box = scroller.current!, column = content.current!.parentElement!;
    const sizes = new ResizeObserver(() => { setRoom(fine.matches && box.clientWidth - column.clientWidth >= 2 * BESIDE ? Math.max(0, box.clientHeight - AROUND) : 0); });
    sizes.observe(box);
    sizes.observe(column);
    return () => sizes.disconnect();
  }, [scroller, content]);
  const ticks = useMemo(() => ticksIn(messages.length, room), [messages.length, room]), words = useMemo(() => ticks.map((one) => wordsOf(messages[one]!)), [ticks, messages, wordsOf]), isThere = ticks.length > 0;
  // told by the browser, as a look at each scroll would move what is read in Safari
  useEffect(() => {
    if (!isThere) return;
    const box = scroller.current!, ids = messages.map(({ id }) => id), known = new Set(ids), begun = new Set<string>();
    const watch = new IntersectionObserver((seen) => {
      for (const { target, isIntersecting } of seen) if (isIntersecting) begun.add(idOf(target)); else begun.delete(idOf(target));
      setRead(ids.findLastIndex((id) => begun.has(id)));
    }, { root: box, rootMargin: `${FAR}px 0px ${Math.min(0, READ - box.clientHeight)}px` });
    for (const row of content.current!.children) if (known.has(idOf(row))) watch.observe(row);
    return () => watch.disconnect();
  }, [messages, first, room, isThere, scroller, content]);
  if (!isThere) return null;
  const last = ticks.length - 1, now = atEnd ? last : tickOf(read, messages.length, ticks.length), stop = Math.min(focus ?? now, last), told = Math.min(over ?? focus ?? Infinity, last), says = (over ?? focus) !== null && words[told];
  const high = highOf(messages.length, room), at = (tick: number): string => `${tick / last * 100}%`;
  const step = (event: KeyboardEvent<HTMLElement>): void => {
    const to = new Map([["ArrowUp", stop - 1], ["ArrowDown", stop + 1], ["Home", 0], ["End", last]]).get(event.key);
    if (to === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    (event.currentTarget.children[Math.max(0, Math.min(to, last))] as HTMLElement).focus();
  };
  return <nav {...shows("minimap")} aria-label={WORDS.map} className="absolute top-1/2 left-2 z-10 w-4 -translate-y-1/2" style={{ height: high }} onKeyDown={step} onPointerLeave={() => setOver(null)} onBlur={() => setFocus(null)} onWheel={({ deltaY }) => scroller.current!.scrollBy({ top: deltaY })}>
    {ticks.map((one, tick) => <button key={messages[one]!.id} type="button" tabIndex={tick === stop ? 0 : -1} aria-label={WORDS.to(one + 1)} aria-description={words[tick]} aria-current={tick === now || undefined} style={{ top: at(tick), height: Math.min(GAP, high / last) }}
      className={`absolute left-0 w-full -translate-y-1/2 before:absolute before:top-1/2 before:left-0 before:border-t hover:before:w-3 hover:before:border-text ${tick === now ? "before:w-3 before:border-strong" : "before:w-2 before:border-faint"}`}
      // after a press of the mouse its words would lie over what it led to
      onPointerEnter={() => setOver(tick)} onFocus={({ currentTarget }) => { if (currentTarget.matches(":focus-visible")) setFocus(tick); }} onClick={() => { used("minimap_jump"); go(messages[one]!.id); }} />)}
    {says && <p aria-hidden className="pointer-events-none absolute left-6 w-60 max-w-[32vw] -translate-y-1/2 rounded-lg border border-hair-strong bg-pop px-3 py-2 text-xs text-strong shadow-card" style={{ top: at(told) }}><span className="line-clamp-2 wrap-anywhere">{says}</span></p>}
  </nav>;
}, (a, b) => a.first === b.first && a.atEnd === b.atEnd && a.go === b.go && a.messages.length === b.messages.length && a.messages.every(({ id }, i) => id === b.messages[i]!.id));
