import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

import { coloursOf, editBetween, editedLine, lineStarts, type Colours } from "../lib/editorColours.ts";
import { canHighlight, highlightRuns, highlightsInMore, SYNC_HIGHLIGHT_LIMIT, type Runs, type Token } from "../lib/highlight.ts";
import { highlightRunsOffThread } from "../lib/highlightOffThread.ts";
import type { OffThreadJob } from "../lib/offThread.ts";
import { VIRTUAL_HIGHLIGHT_CHARS } from "../lib/sourcePreview.ts";
import "./HighlightedCode.css";
import "./EditorColours.css";

interface Asked { source: string; language: string }
interface Answer { language: string; colours: Colours | null }

/**
 * The newest colours there are for a text being edited, of the text itself or of an earlier one, or null for a text
 * drawn plain: no known language, past the limit, one the highlighter gave up on, or the first colours not there yet.
 * One text is with the worker at a time, and after it the newest: a key never waits for one.
 */
export function useEditorColours(source: string, language: string | null): Colours | null {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const wanted = canHighlight(language) && source.length <= VIRTUAL_HIGHLIGHT_CHARS ? language : null;
  const short = useMemo((): Colours | null => {
    if (wanted === null || source.length > SYNC_HIGHLIGHT_LIMIT || highlightsInMore(wanted)) return null;
    try { return coloursOf(source, highlightRuns(source, wanted)); }
    catch { return null; }
  }, [source, wanted]);
  const newest = useRef<Asked | null>(null);
  const running = useRef<OffThreadJob<Runs> | null>(null);
  const gaveUp = answer !== null && answer.language === wanted && answer.colours === null;
  useEffect(() => {
    const ask = (): void => {
      const asked = newest.current;
      if (running.current !== null || asked === null) return;
      const job = running.current = highlightRunsOffThread(asked.source, asked.language);
      void job.promise.then((runs) => {
        if (running.current !== job) return;
        running.current = null;
        if (newest.current === null) return;
        setAnswer({ language: asked.language, colours: runs === null ? null : coloursOf(asked.source, runs) });
        if (newest.current !== asked) ask();
      });
    };
    newest.current = wanted === null || short !== null || gaveUp ? null : { source, language: wanted };
    ask();
  }, [source, wanted, short, gaveUp]);
  useEffect(() => () => {
    const job = running.current;
    newest.current = running.current = null;
    job?.cancel();
  }, []);
  if (wanted === null) return null;
  return short ?? (answer !== null && answer.language === wanted ? answer.colours : null);
}

const sameTokens = (a: { tokens: Token[] }, b: { tokens: Token[] }): boolean =>
  a.tokens.length === b.tokens.length && a.tokens.every((token, index) => token.role === b.tokens[index]!.role && token.text === b.tokens[index]!.text);

const Row = memo(function Row({ tokens }: { tokens: Token[] }) {
  return <div>{tokens.map((token, index) => token.role === null
    ? <Fragment key={index}>{token.text}</Fragment>
    : <span key={index} className={`hl-${token.role}`}>{token.text}</span>)}{"\n"}</div>;
}, sameTokens);

/** The rows are drawn in steps of this many lines, and this many past either edge of the view. */
const ROW_STEP = 10;

/**
 * The text of a text box in colours, drawn over the box, whose own text is transparent. The box stays the one that is
 * edited, scrolled, selected and read out; this follows it, and draws only the lines near its view.
 */
export function EditorColours({ className, text, colours, field }: { className: string; text: string; colours: Colours; field: RefObject<HTMLTextAreaElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const rowHeight = useRef(0);
  const [view, setView] = useState({ first: 0, last: 6 * ROW_STEP });
  const [lineHeight, setLineHeight] = useState(0);
  const starts = useMemo(() => lineStarts(text), [text]);
  const edit = useMemo(() => editBetween(colours.source, text), [colours, text]);
  const first = Math.min(view.first, Math.floor((starts.length - 1) / ROW_STEP) * ROW_STEP);
  const last = Math.min(view.last, starts.length);

  const follow = (): void => {
    const area = field.current;
    const over = box.current;
    const drawn = rows.current;
    if (area === null || over === null || drawn === null) return;
    const height = rowHeight.current;
    if (!(height > 0)) return;
    if (Math.abs(height - lineHeight) * starts.length > 0.5) setLineHeight(height);
    const top = Math.floor(area.scrollTop / height / ROW_STEP) * ROW_STEP;
    const next = { first: Math.max(0, top - ROW_STEP), last: top + (Math.ceil(area.clientHeight / height / ROW_STEP) + 2) * ROW_STEP };
    if (next.first !== view.first || next.last !== view.last) setView(next);
    over.style.top = `${area.offsetTop + area.clientTop}px`;
    over.style.left = `${area.offsetLeft + area.clientLeft}px`;
    over.style.width = `${area.clientWidth}px`;
    over.style.height = `${area.clientHeight}px`;
    // room to scroll as far as the box does, past the drawn rows
    drawn.style.minWidth = area.scrollLeft > 0 ? `${area.scrollLeft + area.clientWidth}px` : "";
    drawn.style.marginBottom = `${area.clientHeight}px`;
    over.scrollTop = area.scrollTop;
    over.scrollLeft = area.scrollLeft;
  };
  const followRef = useRef(follow);
  useLayoutEffect(() => {
    followRef.current = follow;
    follow();
  });
  useEffect(() => {
    const area = field.current;
    const drawn = rows.current;
    if (area === null || drawn === null) return;
    // at once, not when React next draws: rows drawn a frame later would leave the box's new lines without their text
    const now = (): void => flushSync(() => followRef.current());
    const resized = new ResizeObserver((entries) => {
      // The height a row has after the browser's rounding: the declared one is a screen off after some thousand lines.
      // Only the observer gives it in full: a computed style has six digits, and a rectangle takes in an animation's scale.
      for (const { target, contentRect } of entries) if (target === drawn) rowHeight.current = contentRect.height / drawn.childElementCount;
      now();
    });
    resized.observe(area);
    resized.observe(drawn);
    area.addEventListener("scroll", now, { passive: true });
    return () => {
      resized.disconnect();
      area.removeEventListener("scroll", now);
    };
  }, [field]);

  return <div ref={box} className={`file-editor-colours ${className}`} aria-hidden="true" inert>
    <div style={{ height: first * lineHeight }} />
    <div ref={rows}>
      {Array.from({ length: last - first }, (_, index) => {
        const line = first + index;
        return <Row key={line} tokens={editedLine(colours, edit, text, starts[line]!, line + 1 < starts.length ? starts[line + 1]! - 1 : text.length)} />;
      })}
    </div>
  </div>;
}
