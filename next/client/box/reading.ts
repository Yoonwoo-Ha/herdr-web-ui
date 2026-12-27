import type { Token, Tokens, TokensList } from "marked";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { partsOf, tokensOf } from "../chat/lexer.ts";
import { BLOCKS, plain } from "../chat/markdown.tsx";
import { tagsOf } from "./tags.ts";

/** A shorter text is read at once. A longer one has so long; whoever asks for it all the same waits longer. */
const LONG = 10_000, MOST_MS = 2_000, PATIENT_MS = 20_000, /** Until what reads it has come. */ COMES_MS = 15_000;
/** A paragraph, a list, a table or what stands between two tags is drawn in one go, and a phone stands still over a longer one: a log is all one paragraph. */
const MOST_BLOCK = 50_000;
const isTooLong = (tokens: TokensList): boolean => tokens.some(({ type, raw }) => type !== "code" && raw.length > MOST_BLOCK) || partsOf(tokens, BLOCKS).some(({ from, to, html }) => html && tokens.slice(from, to).reduce((sum, { raw }) => sum + raw.length, 0) > MOST_BLOCK);

/** `text` as the reader of Markdown has it, null until then and for no text; what stood there stays until what comes after it is read. `given` is told where it takes too long, unless somebody is `patient`. */
export function useReading(text: string | null, patient: boolean, givenUp: () => void): TokensList | null {
  const short = useMemo(() => {
    if (text === null || text.length >= LONG) return null;
    // too deep for the stack: it stands there as it was written
    try { return tokensOf(text); } catch { return Object.assign([{ type: "unread", raw: text }], { links: {} }) as TokensList; }
  }, [text]);
  const [long, setLong] = useState<TokensList | null>(null), tell = useRef(givenUp);
  tell.current = givenUp;
  useEffect(() => {
    if (text === null || text.length < LONG) return setLong(null);
    const worker = new Worker(new URL("./reads.ts", import.meta.url), { type: "module" });
    let timer: ReturnType<typeof setTimeout>, came = false;
    const end = (): void => { clearTimeout(timer); worker.terminate(); }, giveUp = (): void => { end(); tell.current(); };
    const take = (tokens: TokensList): void => { if (!patient && isTooLong(tokens)) giveUp(); else { end(); setLong(tokens); } };
    worker.onmessage = ({ data }: MessageEvent<TokensList | null>) => {
      if (data) return take(data);
      came = true;
      clearTimeout(timer);
      timer = setTimeout(giveUp, patient ? PATIENT_MS : MOST_MS);
      worker.postMessage(text);
    };
    // a browser of 2021 may know no such worker, or the connection is gone: whoever asks for it all the same has it read here
    worker.onerror = () => { if (came || !patient) return giveUp(); end(); try { take(tokensOf(text)); } catch { giveUp(); } };
    timer = setTimeout(giveUp, COMES_MS);
    return end;
  }, [text, patient]);
  return short ?? (text === null ? null : long);
}

/** A heading of a text: how deep it stands among the others, and its number, by which it is found on the page. */
export interface Heading { at: number; depth: number; text: string }
/** Its words as the page shows them: a tag is none of them, but for one that stands there as it was written (tags.ts). */
function said(tokens: readonly Token[]): string {
  const tags = tagsOf(tokens.map(({ type, raw }) => type === "html" ? raw : null));
  return (tokens as readonly Tokens.Generic[]).map(({ type, raw, tokens, text = "" }, i) => type === "html" ? plain(tags[i]?.join("").replace(/<[^<>]*>/g, "") ?? raw) : tokens ? said(tokens) : plain(String(text))).join("");
}
/** Those that stand by themselves, not in a quote or a list. */
export function headingsOf(tokens: TokensList): Heading[] {
  const all = (tokens as Tokens.Generic[]).flatMap((token) => { const text = token.type === "heading" ? said(token.tokens ?? []).replace(/\s+/g, " ").trim() : ""; return text ? [{ token, text, depth: Number(token["depth"]) }] : []; });
  const least = Math.min(...all.map(({ depth }) => depth));
  return all.map(({ token, text, depth }, at) => { token["at"] = at; return { at, depth: depth - least, text }; });
}

const ABOVE = 12;
/** What is drawn of a text by now: its first `most` parts, and behind them those of the text that `was` there before, until the new ones have taken their places. */
export interface Drawing { tokens: TokensList | null; most: number; was: { tokens: TokensList; most: number } | null }
/** One more part, of about BLOCKS blocks, comes in each turn, so that whoever scrolls or presses comes in between; and `goTo` goes to a heading in it, once that is there, unless somebody has gone on by themselves. */
export function useParts(tokens: TokensList | null, scroller: RefObject<HTMLElement | null>): { drawing: Drawing; goTo: (at: number) => void } {
  const [now, setNow] = useState<Drawing>({ tokens, most: 1, was: null }), wanted = useRef<number | null>(null), parts = useMemo(() => tokens ? partsOf(tokens, BLOCKS) : [], [tokens]);
  // whoever comes back from its source has it part by part again
  const drawing: Drawing = now.tokens === tokens ? now : { tokens, most: 1, was: tokens && (now.was ?? (now.tokens && { tokens: now.tokens, most: now.most })) };
  if (drawing !== now) setNow(drawing);
  const look = (): void => {
    // one of the text before has another number
    const box = scroller.current, heading = wanted.current === null || !box ? undefined : [...box.querySelectorAll(`[data-at="${wanted.current}"]`)].find((one) => !one.closest("[data-was]"));
    if (!box || !heading) return;
    wanted.current = null;
    // in a part that is folded it is out of sight
    for (let fold = heading.closest("details"); fold; fold = fold.parentElement!.closest("details")) fold.open = true;
    box.scrollTop += heading.getBoundingClientRect().top - box.getBoundingClientRect().top - ABOVE;
  };
  // the headings of another text have other numbers
  const last = useRef(tokens);
  useEffect(() => { if (tokens === null) return; if (last.current !== null && last.current !== tokens) wanted.current = null; last.current = tokens; }, [tokens]);
  useEffect(() => {
    if (tokens === null) return;
    look();
    const { most, was } = drawing, isAll = most >= parts.length;
    if (isAll && !was) return;
    const next = setTimeout(() => setNow((now) => now !== drawing ? now : isAll ? { ...now, was: null } : { ...now, most: parts.findIndex(({ to }) => to >= parts[most - 1]!.to + BLOCKS) + 1 || parts.length }));
    return () => clearTimeout(next);
  }, [drawing, parts]);
  useEffect(() => {
    const box = scroller.current, stay = (): void => { wanted.current = null; };
    for (const kind of ["wheel", "touchstart", "keydown"] as const) box?.addEventListener(kind, stay, { passive: true });
    return () => { for (const kind of ["wheel", "touchstart", "keydown"] as const) box?.removeEventListener(kind, stay); };
  }, [tokens === null]);
  return { drawing, goTo: (at) => { wanted.current = at; look(); } };
}
