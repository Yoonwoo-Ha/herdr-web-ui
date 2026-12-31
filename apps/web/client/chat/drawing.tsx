import { Fragment, type ReactNode, useMemo } from "react";
import { byCells, type Gap, gapsOf, isDrawing } from "./boxes.ts";

export { isDrawing };
/** Where a drawing has blanks that take another room; null for a text in which nothing is drawn. */
export const useGaps = (text: string): readonly Gap[] | null => useMemo(() => isDrawing(text) ? gapsOf(text) : null, [text]);
const wide = (text: string): ReactNode => byCells(text).map((part, i) => i % 2 ? <span key={i} className="wide">{part}</span> : <Fragment key={i}>{part}</Fragment>);

/**
 * Text as it is, and where something is drawn in it, text whose columns stand as in a terminal. No font on a phone has Hangul exactly twice as wide as a line, so each wide
 * sign is given a box of two cells; it is copied and selected as before. `gaps`: those of the whole text, of which this is what stands from `from` on.
 */
export function Drawn({ text, gaps, from = 0 }: { text: string; gaps: readonly Gap[] | null; from?: number }) {
  if (!gaps) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const { at: place, blanks, cells } of gaps) {
    const start = place - from;
    if (start < at || start + blanks > text.length) continue;
    parts.push(<Fragment key={at}>{wide(text.slice(at, start))}</Fragment>, <span key={start} className="inline-block" style={{ width: `${cells}ch` }}>{text.slice(start, at = start + blanks)}</span>);
  }
  return <>{parts}{wide(text.slice(at))}</>;
}
export const Drawing = ({ text }: { text: string }) => <Drawn text={text} gaps={useGaps(text)} />;
