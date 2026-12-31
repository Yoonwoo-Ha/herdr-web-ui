import { type CSSProperties, memo, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { Token } from "../chat/colours.ts";
import type { Mark } from "./marked.ts";
import "../chat/code.css";
import "./lines.css";

/** A line as it is drawn: its number, its text or that in its colours, whether it came or went, and which part of it changed. */
export interface Line { n: number; text: string | readonly Token[]; sign?: "+" | "-"; mark?: Mark | undefined; /** That part is what somebody looks for. */ sought?: boolean; /** `n` is its number in the file as it was. */ old?: boolean }
/** Two stand beside each other: as it was and as it is, or nothing. */
type Row = Line | readonly [Line | null, Line | null];

/** So many lines are drawn as one part, which costs nothing until it comes near. */
const PART = 200;
/** In a longer text a part has no lines before it was near: a phone would stand still over a million of them. */
const MOST_AT_ONCE = 5_000;

/** The colours of a text, line by line: a comment over several lines is cut where they end. */
export function byLine(tokens: readonly Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const { text, type } of tokens) text.split("\n").forEach((part, i) => {
    if (i > 0) lines.push([]);
    if (part) lines[lines.length - 1]!.push({ text: part, type });
  });
  return lines;
}

const drawn = (text: Line["text"]): ReactNode => typeof text === "string" ? text : text.map(({ text, type }, i) => type ? <span key={i} className={`c-${type}`}>{text}</span> : text);
/** The signs of a line between two places, in their colours. */
function between(text: Line["text"], from: number, to: number): Line["text"] {
  if (typeof text === "string") return text.slice(from, to);
  let at = 0;
  return text.flatMap(({ text, type }) => { const start = at; at += text.length; const part = text.slice(Math.max(0, from - start), Math.max(0, to - start)); return part ? [{ text: part, type }] : []; });
}

/** A box of lines with numbers and signs that are not copied, for `Parts` of a file with `most` lines. `mark` is the one to show, and `go` what tells one from the other where a line is asked for by its place. */
export function Lines({ own, most, mark = null, go: to = mark, wrap, label, children }: { own: RefObject<HTMLPreElement | null>; most: number; mark?: number | null; go?: string | number | null; wrap: boolean; label: string; children: ReactNode }) {
  useEffect(() => {
    const host = own.current, row = to === null ? null : host?.querySelector<HTMLElement>("[data-mark]");
    if (!host || !row) return;
    const go = (): number => {
      // of a line that is higher than the box it is what somebody looks for that has to be seen
      const isHigh = row.offsetHeight > host.clientHeight, sought = isHigh && host.querySelector("[data-sought]");
      (sought || row).scrollIntoView({ block: isHigh && !sought ? "start" : "center" });
      return host.scrollTop;
    };
    // what stands above it gets higher as it is drawn, and all of it as the letters come. Until somebody scrolls the line is brought back here:
    // a browser that moves the box by itself, as WebKit by too much now and then, would look like that somebody
    host.style.overflowAnchor = "none";
    let at = go(), isOver = false;
    const again = (): void => { if (!isOver && host.scrollTop === at) at = go(); };
    void document.fonts?.ready.then(again);
    document.fonts?.addEventListener("loadingdone", again);
    // a keyboard that comes up after it leaves less room
    const room = new ResizeObserver(again);
    for (const one of [host, ...host.children]) room.observe(one);
    // lines that somebody unfolds come between them
    const news = new MutationObserver((all) => { for (const { addedNodes } of all) for (const one of addedNodes) if (one instanceof Element) room.observe(one); again(); });
    news.observe(host, { childList: true });
    const over = (): void => { isOver = true; host.style.overflowAnchor = ""; host.removeEventListener("scroll", moved); room.disconnect(); news.disconnect(); document.fonts?.removeEventListener("loadingdone", again); };
    const moved = (): void => { if (host.scrollTop !== at) over(); };
    host.addEventListener("scroll", moved);
    return over;
  }, [to]);
  return <pre ref={own} tabIndex={0} aria-label={label} className={`lines of-file min-h-0 flex-1 overflow-auto overscroll-contain py-2 text-sm leading-[calc(1.25rem*var(--file-lead))] outline-none ${wrap ? "wraps" : ""}`} style={{ "--n": `${Math.max(3, String(most).length)}ch` } as CSSProperties}>{children}</pre>;
}

/** `count` lines, each as `line` tells it; the one at `mark`, counted from 1, is there to be seen. */
export const Parts = ({ count, line, mark = null }: { count: number; line: (at: number) => Row; mark?: number | null }) => <>
  {Array.from({ length: Math.ceil(count / PART) }, (_, i) => <Part key={i} from={i * PART} to={Math.min(count, (i + 1) * PART)} line={line} late={count > MOST_AT_ONCE} mark={mark !== null && mark > i * PART && mark <= (i + 1) * PART ? mark : null} />)}
</>;

const Part = memo(function Part({ from, to, line, late, mark }: { from: number; to: number; line: (at: number) => Row; late: boolean; mark: number | null }) {
  const [seen, setNear] = useState(!late), near = seen || mark !== null, own = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (near) return;
    const watch = new IntersectionObserver((seen) => { if (seen.some(({ isIntersecting }) => isIntersecting)) setNear(true); }, { root: own.current!.closest("pre"), rootMargin: "1500px 0px" });
    watch.observe(own.current!);
    return () => watch.disconnect();
  }, [near]);
  const height = `calc(${(to - from) * 1.25}rem * var(--file-lead))`;
  if (!near) return <div ref={own} style={{ height }} />;
  return <div className="part" style={mark === null ? { containIntrinsicBlockSize: `auto ${height}` } : { contentVisibility: "visible" }}>{Array.from({ length: to - from }, (_, i) => {
    const one = line(from + i), marked = from + i + 1 === mark;
    return "n" in one ? <OneLine key={i} {...one} marked={marked} /> : <div key={i} className="beside">{one.map((half, side) => half ? <OneLine key={side} {...half} marked={marked} /> : <div key={side} className="none" />)}</div>;
  })}</div>;
});
const OneLine = ({ n, text, sign, mark, sought, old, marked }: Line & { marked: boolean }) => <div {...old && !sign ? { "data-old": n } : { "data-n": n }} data-s={sign} data-mark={marked || undefined} className={`numbered ${marked ? "bg-accent-soft" : ""}`}>{mark ? <>{drawn(between(text, 0, mark[0]))}<mark data-sought={sought || undefined}>{drawn(between(text, ...mark))}</mark>{drawn(between(text, mark[1], Infinity))}</> : drawn(text)}{"\n"}</div>;
