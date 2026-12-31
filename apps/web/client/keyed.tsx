import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import type { KEYS, Question } from "../../../packages/wire/v1.ts";
import { useBegun } from "./chat/card.tsx";
import { Drawing } from "./chat/drawing.tsx";
import { composes } from "./keys.ts";
import { isTrouble, type Sent } from "./outbox.ts";
import { use, usedIn } from "./used.ts";
import { language } from "./words.ts";

const words = language === "ko"
  ? { shown: "터미널에 보이는 그대로예요. 화면이 묻는 키를 누르세요.", terminal: "터미널에 보이는 것", keys: "터미널 키", press: (key: string) => `${key} 누르기`, own: "직접 입력 (Enter는 따로)", type: "입력" }
  : language === "ja"
    ? { shown: "ターミナルの表示をそのまま映しています。求められているキーを押してください。", terminal: "ターミナルの表示", keys: "ターミナルキー", press: (key: string) => `${key} を押す`, own: "文字を入力（Enter は別）", type: "入力" }
    : language === "zh"
      ? { shown: "这是终端当前显示的内容。请按它要求的键。", terminal: "终端显示的内容", keys: "终端按键", press: (key: string) => `按 ${key}`, own: "输入文字（不含 Enter）", type: "输入" }
      : { shown: "This is what the terminal shows. Press the key it asks for.", terminal: "What the terminal shows", keys: "Terminal keys", press: (key: string) => `Press ${key}`, own: "Type into it, without Enter", type: "Type" };

type Key = typeof KEYS[number];
/** As they are written on a keyboard; a number is its own name. */
const NAMES: Partial<Record<Key, string>> = { up: "↑", down: "↓", left: "←", right: "→", space: "Space", tab: "Tab", esc: "Esc", enter: "Enter" };
/** They only move, which is seen, and choose nothing: so one may be pressed right after the other. */
const MOVES: ReadonlySet<Key> = new Set<Key>(["up", "down", "left", "right"]);

/** The keys a dialog may want: the numbers that begin its rows, what it names itself, and those that every one knows. */
function keysOf(text: string): Key[] {
  const numbers = new Set([...text.matchAll(/^\W*([1-9])(?:[.):\]]| \()/gm)].map(([, number]) => number as Key));
  return [...[...numbers].sort(), "up", "down", ...(/[←→⇆⇄↔]/.test(text) ? ["left", "right"] as const : []), ...(/\bspace\b/i.test(text) ? ["space"] as const : []), ...(/\btab\b/i.test(text) ? ["tab"] as const : []), "esc", "enter"];
}

/**
 * A dialog Ovis cannot read, answered as in the terminal: what that shows, and one key at a time. Each goes in only while
 * the terminal shows this very screen. What is written goes in without Enter: that is a key of its own.
 */
export function Keyed({ question, screen: { id, text }, sent, still, busy, terminal, press }: {
  question: string; screen: NonNullable<Question["screen"]>; sent: Sent | undefined; /** Nobody has read it yet, or a key is on its way. */ still: boolean; /** A key is on its way. */ busy: boolean; terminal: ReactNode;
  /** False where it did not go. `free`: also where nobody has read it yet. */ press: ((key: Key | null, words: string | null, free: boolean) => boolean) | null;
}) {
  const [own, setOwn] = useBegun(`${question} own`, "");
  const shows = useRef<HTMLPreElement>(null), atEnd = useRef(true), last = sent?.what.kind === "answer" ? sent.what : null;
  const free = (key: Key): boolean => MOVES.has(key) && MOVES.has(last?.options[0] as Key);
  // what waits for an answer stands at the end; whoever moves in a long list has scrolled to that
  useLayoutEffect(() => { if (atEnd.current) shows.current!.scrollTop = shows.current!.scrollHeight; }, [id]);
  // words that did not go in are there to be sent again
  useEffect(() => { if (sent && isTrouble(sent) && sent.state !== "unclear" && last?.text) setOwn((now) => now || last.text!); }, [sent]);
  const type = (): void => { if (own && !still && press!(null, own, false)) setOwn(() => ""); };
  const button = "grid min-h-8.5 min-w-10 flex-none place-items-center rounded-md border border-line bg-raised px-2.5 font-mono text-sm text-strong hover:bg-hover aria-disabled:opacity-50 touch:min-h-11 touch:min-w-11";
  return <>
    <p className="flex-none px-2 text-sm text-dim">{press && words.shown} {terminal}</p>
    <pre ref={shows} className="min-h-28 overflow-y-auto overscroll-contain rounded-xl border border-hair bg-frame px-3 py-2 text-xs/normal break-words whitespace-pre-wrap shadow-edge" tabIndex={0} aria-label={words.terminal} onScroll={({ currentTarget: { scrollTop, clientHeight, scrollHeight } }) => { atEnd.current = scrollTop + clientHeight > scrollHeight - 4; }}><Drawing text={text} /></pre>
    {press && <>
      <div className="flex flex-none flex-wrap gap-1.5 px-1" role="group" aria-label={words.keys}>
        {keysOf(text).map((key) => <button key={key} type="button" {...use("card_key")} className={button} aria-label={words.press(NAMES[key] ?? key)} aria-disabled={free(key) ? busy : still} onClick={() => press(key, null, free(key))}>{NAMES[key] ?? key}</button>)}
      </div>
      <div className="flex flex-none items-center gap-1.5 px-1 pb-safe">
        <input className="min-h-8.5 min-w-0 flex-1 rounded-md border border-line-strong bg-input px-3 text-chat text-text touch:min-h-11 touch:text-field" value={own} placeholder={words.own} aria-label={words.own} autoCapitalize="none" autoCorrect="off" onChange={({ target: { value } }) => setOwn(() => value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !composes(event.nativeEvent)) { event.preventDefault(); if (own) usedIn(event.currentTarget, "card_type"); type(); } }} />
        <button type="button" {...use("card_type")} className={button} aria-disabled={still || !own} onClick={type}>{words.type}</button>
      </div>
    </>}
  </>;
}
