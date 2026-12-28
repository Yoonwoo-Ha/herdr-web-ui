import { useSyncExternalStore } from "react";
import { saidOf } from "./ends.ts";
import { type Item, waits } from "./news.ts";
import { language } from "./words.ts";

const WORDS = {
  en: { asks: (who: string, where: string) => `${who} needs an answer in ${where}.`, done: (who: string, where: string) => `${who} finished in ${where}.`, failed: (who: string, where: string) => `${who} stopped on an error in ${where}.` },
  ja: { asks: (who: string, where: string) => `${where} の ${who} が回答を待っています。`, done: (who: string, where: string) => `${where} の ${who} が完了しました。`, failed: (who: string, where: string) => `${where} の ${who} がエラーで停止しました。` },
  zh: { asks: (who: string, where: string) => `${where} 中的 ${who} 正在等你回答。`, done: (who: string, where: string) => `${where} 中的 ${who} 已完成。`, failed: (who: string, where: string) => `${where} 中的 ${who} 因错误停止。` },
  ko: { asks: (who: string, where: string) => `${where}의 ${who}: 답을 기다려요.`, done: (who: string, where: string) => `${where}의 ${who}: 다 끝났어요.`, failed: (who: string, where: string) => `${where}의 ${who}: 오류로 멈췄어요.` },
}[language];
/** More than this is for reading, not for hearing by itself. */
const MOST = 300;
/** So long after the last line all are gone, not to be found again in the page. One that went while the next is read would take that with it. */
const STAYS_MS = 30_000;

let lines: readonly { n: number; words: string }[] = [], n = 0, over: ReturnType<typeof setTimeout>;
const readers = new Set<() => void>();
const set = (now: typeof lines): void => { lines = now; for (const reader of readers) reader(); };
const listen = (reader: () => void): (() => void) => { readers.add(reader); return () => readers.delete(reader); };

/** Has a screen reader say this once, after what it says now. Nobody hears a page that is hidden. */
export function say(words: string): void {
  if (document.hidden) return;
  set([...lines, { n: n++, words: words.length > MOST ? `${words.slice(0, MOST).trimEnd()}…` : words }]);
  clearTimeout(over);
  over = setTimeout(() => set([]), STAYS_MS);
}

/** Something happened in a pane nobody looks at, or a terminal ended. */
export const tell = (item: Item, where: string): void => say(item.ends ? [item.pane?.title, where, saidOf(item)].filter(Boolean).join(", ") : WORDS[waits(item) ? "asks" : item.pane.failed ? "failed" : "done"](item.pane.title, where));

/** What Ovis has a screen reader say by itself. `aria-live` on the element: an open dialog hides all else of the page from it, but not this. */
export const Spoken = () => <div className="sr-only" aria-live="polite">{useSyncExternalStore(listen, () => lines).map(({ n, words }) => <p key={n}>{words}</p>)}</div>;
