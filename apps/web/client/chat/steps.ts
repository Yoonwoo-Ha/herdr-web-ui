import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Row } from "./rows.ts";
import { HANGS } from "./scroll.ts";
import { isIn, type TurnRow } from "./turns.ts";

/** So much comes onto the screen at once: a row counts for one, and its words for one more by so many signs. */
const STEP = 48, SIGNS = 150;

type Any = Row | TurnRow | { kind: "gap"; id: string };

const is = (row: Any, id: string | null): boolean => row.id === id || (id !== null && row.kind !== "gap" && isIn(row, id));

/** The first row of the next step, where those from `first` on are there. */
function stepUp(rows: readonly Any[], first: number): number {
  for (let room = STEP; first > 0 && room > 0;) { const row = rows[--first]!; room -= 1 + (row.kind === "entry" && "text" in row.entry ? row.entry.text.length / SIGNS : 0); }
  return first;
}

/** The first of `rows` that is drawn already; -1 where none is. */
function stays(rows: readonly Any[], { rows: before, first }: { rows: readonly Any[]; first: number }): number {
  const drawn = new Set(before.slice(first).map(({ id }) => id));
  return rows.findIndex(({ id }) => drawn.has(id));
}

/**
 * The first of the rows that is drawn. What a chat begins with, and an older page of it, comes from its lower end upwards, some
 * rows at a time: all of it at once would hold up whoever scrolls, or waits for the chat. Where it is to be there `whole` it is
 * drawn at once, and what is drawn stays, also where the PC tells the newest page anew and that begins further down. `settle`
 * is told before each step.
 */
export function useSteps(rows: readonly Any[], whole: boolean, scroller: RefObject<HTMLElement | null>, settle: () => unknown): { first: number; /** Draws all down from this row, at once. */ drawTo: (id: string) => void } {
  const [top, setTop] = useState<string | null>(null), now = useRef({ rows, first: rows.length }), at = rows.findIndex((row) => is(row, top)), known = at >= 0 ? at : stays(rows, now.current);
  const first = whole ? 0 : known >= 0 ? known : stepUp(rows, rows.length), begins = rows[0]?.id;
  now.current = { rows, first };
  // not with each word that is written at the end
  useLayoutEffect(() => {
    if (begins === undefined) return;
    const box = scroller.current, next = (): void => { const { rows, first } = now.current; setTop(rows[stepUp(rows, first)]?.id ?? null); };
    // with less than a screen they would stand at its upper edge for a moment
    if (first === 0 || (box && box.clientHeight > 0 && box.scrollHeight < 2 * box.clientHeight)) return next();
    let timer: ReturnType<typeof setTimeout> | undefined, frame = 0;
    const step = (): void => { timer = setTimeout(() => { settle(); flushSync(next); }); };
    // Chrome draws nothing for 0.1 s while timers follow each other, so there a step waits for a picture; nobody looks at a page that draws none.
    // Elsewhere there is one now and then by itself, and `settle` stops a wheel: with a step in each picture that would stand for as many
    if (HANGS) step(); else frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [begins, first, scroller, settle]);
  const drawTo = useCallback((id: string): void => {
    const { rows, first } = now.current, at = rows.findIndex((row) => is(row, id));
    if (at >= 0 && at < first) flushSync(() => setTop(id));
  }, []);
  return { first, drawTo };
}
