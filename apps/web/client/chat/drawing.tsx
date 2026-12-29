import { Fragment } from "react";

/** What takes two cells of a terminal: Hangul, Chinese, Japanese, full-width signs and emoji. */
const WIDE = /([\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]\ufe0f?)/u;

/** Whether `text` is drawn with lines and blocks, so that its columns have to stand under each other. */
export const isDrawing = (text: string): boolean => /[\u2500-\u259f]/.test(text);

/**
 * Text as it is, and where something is drawn in it, text whose columns stand as in a terminal. No font on a phone has Hangul exactly twice as wide as a line, so each wide
 * sign is given a box of two cells; it is copied and selected as before.
 */
export function Drawing({ text, drawn = isDrawing(text) }: { text: string; /** Whether it is part of something drawn. */ drawn?: boolean }) {
  if (!drawn) return <>{text}</>;
  return <>{text.split(WIDE).map((part, i) => i % 2 ? <span key={i} className="wide">{part}</span> : <Fragment key={i}>{part}</Fragment>)}</>;
}
