import { Check, Copy } from "lucide-react";
import type { Token, Tokens } from "marked";
import { type ReactNode, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { use } from "../used.ts";
import { language, t } from "../words.ts";
import { copy } from "../copy.ts";
import { Rests } from "../parts.tsx";
import { chartOf } from "./charts.ts";
import { isBreak, plain } from "./markdown.tsx";
import { more } from "./more-words.ts";
import { isLined } from "./paths.ts";

/** What stands under an answer, or beside a message of one's own: its time, and copies of it as it was written and as plain words. */
export function Foot({ text, at, own }: { text: string; at: number | null; own?: boolean }) {
  const [failed, setFailed] = useState(false), done = (ok: boolean): void => setFailed(!ok), told = useAged(() => at === null ? "" : timeOf(at));
  const time = at !== null && <time className="tabular-nums" dateTime={new Date(at).toISOString()} title={said(at, { dateStyle: "full", timeStyle: "medium" })}>{told}</time>;
  const ONLY_MOUSE = "touch:hidden", ONLY_TOUCH = "hidden touch:inline";
  return <>
    {own ? <>{time}{text && <Take label={more.copyMessage} words={() => text} done={done} />}</> : <>
      <Take label={more.copyMarkdown} words={() => text} done={done}><span className={ONLY_TOUCH}>MD</span></Take>
      <Take label={more.copyPlain} words={() => plainly(text)} done={done} sign={false}><span className={ONLY_TOUCH}>TXT</span><span className={ONLY_MOUSE}>{more.plain}</span></Take>
      {time}</>}
    {failed && <span className="ml-1 text-notice" role="alert">{more.notCopied}</span>}
  </>;
}

/** A spreadsheet would run such a cell; `-5` is a number, and `--force` a word. */
const FORMULA = /^(?:[=@]|[+-](?!(?:[\d.,]+%?|-?[a-z][\w-]*)$))/i;
/** The copies of a table: as it was written, and for a spreadsheet. */
export function TableCopies({ table: { raw, header, rows } }: { table: Tokens.Table }) {
  const [failed, setFailed] = useState(false), done = (ok: boolean): void => setFailed(!ok);
  const cell = ({ tokens }: Tokens.TableCell): string => { const words = wordsIn(tokens).split("\n").map((line) => line.trim()).join("\n").replace(FORMULA, "'$&"); return /[",\n]/.test(words) ? `"${words.replace(/"/g, '""')}"` : words; };
  return <>{failed && <span className="mr-1 text-notice" role="alert">{more.notCopied}</span>}
    <Take label={more.copyTable} words={() => raw.trim()} done={done}>MD</Take>
    <Take label={more.copyCsv} words={() => [header, ...rows].map((row) => row.map(cell).join(",")).join("\n")} done={done}>CSV</Take></>;
}
const wordsIn = (tokens: readonly Token[]): string => tokens.map((token) => token.type === "br" || isBreak(token) ? "\n" : token.type !== "image" && "tokens" in token && token.tokens ? wordsIn(token.tokens) : token.type === "text" ? plain(token["text"]) : "text" in token ? token.text as string : token.raw).join("");

/** `sign`: with a mouse it has the sign of a copy too, and not its words alone. */
function Take({ label, words, done, sign = true, children }: { label: string; words: () => string; done: (ok: boolean) => void; sign?: boolean; children?: ReactNode }) {
  const [copied, setCopied] = useState(false), Sign = copied ? Check : Copy;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return <button type="button" {...use("chat_copy_message")} className="flex min-h-6 min-w-6 items-center justify-center gap-1 rounded-sm px-1 hover:bg-hover hover:text-strong touch:min-h-11 touch:min-w-11" aria-label={copied ? t.copied : label} title={label}
    onClick={() => { void copy(words()).then((ok) => { setCopied(ok); done(ok); }); }}><Sign size={13} className={`${copied ? "text-done" : ""} ${sign || copied ? "" : "touch:block hidden"}`} />{children}</button>;
}

/** What says a time takes longer to make than all the rest of a foot, so one of each kind is kept. It is given the hour of here as one of UTC: somebody may travel. */
const sayers = new Map<string, Intl.DateTimeFormat>();
function said(at: number, how: Intl.DateTimeFormatOptions): string {
  const kind = JSON.stringify(how), sayer = sayers.get(kind) ?? new Intl.DateTimeFormat(language, { ...how, timeZone: "UTC" });
  sayers.set(kind, sayer);
  return sayer.format(at - new Date(at).getTimezoneOffset() * 60_000);
}

/** Whose words grow old: one clock for all of them, however many stand in a chat, and a look at it as somebody comes back to the page. */
const aging = new Set<() => void>(), AGES_MS = 30_000;
const age = (): void => { for (const grows of aging) grows(); };
let clock: ReturnType<typeof setInterval> | undefined;
function ages(changed: () => void): () => void {
  if (aging.size === 0) { clock = setInterval(age, AGES_MS); document.addEventListener("visibilitychange", age); }
  aging.add(changed);
  return () => {
    aging.delete(changed);
    if (aging.size === 0) { clearInterval(clock); document.removeEventListener("visibilitychange", age); }
  };
}
const never = (): (() => void) => () => {};
/** What is said of a time, for as long as somebody can see it: `14:05` is yesterday's once that day is over. */
export const useAged = (says: () => string): string => useSyncExternalStore(useContext(Rests) ? never : ages, says);

const DAY = 86_400_000;
/** `14:05`, `yesterday at 14:05`, `12/3 14:05`. */
export function timeOf(at: number): string {
  const time = said(at, { hour: "2-digit", minute: "2-digit" }), today = new Date(), days = Math.round((today.setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / DAY);
  if (days <= 0) return time;
  return days === 1 ? more.yesterdayAt(time) : `${said(at, { ...new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }, month: "numeric", day: "numeric" })} ${time}`;
}

/** Markdown without its marks: of a link its words, and code as it is, without its fences. */
export function plainly(markdown: string): string {
  let fence: string | null = null;
  return markdown.split("\n").flatMap((line) => {
    const mark = /^[ \t]*(```+|~~~+)(.*)$/.exec(line);
    if (fence !== null) {
      if (!mark || !mark[1]!.startsWith(fence) || mark[2]!.trim()) return [line];
      fence = null;
      return [];
    }
    if (mark && !mark[2]!.includes("`")) { fence = mark[1]!; return []; }
    const chart = chartOf(line);
    if (chart) return [chart.title ?? chart.name];
    // the links last: what stands behind one is no part of a path in it
    return [line.replace(/(\*\*|__|~~|`)(?=\S)(.*?)\1/g, (all: string, mark: string, words: string, at: number, line: string) => mark === "__" && isLined(line.slice(0, at), line.slice(at)) ? all : words).replace(/!?\[([^[\]]*)\]\((?:https?:\/\/|mailto:)[^)\s]{0,2000}\)/gi, "$1").replace(/^(?:#{1,6}[ \t]+|>[ \t]?)/, "")];
  }).join("\n");
}
