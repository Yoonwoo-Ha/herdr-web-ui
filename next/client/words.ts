import { speaks } from "./settings.ts";
import { pageIsThere } from "./page.ts";
import type { words } from "./words/en.ts";

/** Each language is a file of its own: a page fetches the one it shows, and beside the entry (vite.config.ts). */
const LANGUAGES = { en: () => import("./words/en.ts"), ko: () => import("./words/ko.ts"), ja: () => import("./words/ja.ts"), zh: () => import("./words/zh.ts") };
export const language = speaks();
/** Whether somebody chose another since: a page has the words of one language for good. */
export const isOutdated = (): boolean => speaks() !== language;

export type Words = typeof words;
/**
 * Every word a person reads in the first picture, and those more than one part says. What only a part says that is fetched later belongs
 * beside that part, as the words of the chat, the terminal, the boxes, the usage limits and the menus are.
 * It is here once `learn` is through, before anything is drawn: a file of the entry can read it in its functions, and not while it is loaded.
 */
export let t: Words;
/** Without its words the page says nothing at all: they are asked for until they come. Chrome before 156 remembers that they did not, and asks for them no more until the page begins anew. */
export const learn = (tries = 1): Promise<void> => LANGUAGES[language]().then((of) => { t = of.words; }, async () => {
  await new Promise((again) => { setTimeout(again, 1_000); });
  // this one is over then, though its words may still come
  return tries % 3 === 0 && await pageIsThere() ? new Promise(() => location.reload()) : learn(tries + 1);
});

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** How long something has lasted, as the list has room for it; the longer words are in times.ts. */
export const age = (ms: number): string => ms < MINUTE ? "<1m" : ms < HOUR ? `${Math.floor(ms / MINUTE)}m` : ms < DAY ? `${Math.floor(ms / HOUR)}h` : `${Math.floor(ms / DAY)}d`;
