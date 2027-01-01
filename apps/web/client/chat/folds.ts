import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Row } from "./rows.ts";
import { chatSettings } from "./settings.ts";
import { leftAt } from "./scroll.ts";
import { beginOf, fold, idsOf, isIn, type Line, type Seen, type TurnRow, type Watched, watched, wholeFrom } from "./turns.ts";

/** So many rows of a turn that somebody opens are there at once, which is more than a screen, and so many more with each step. */
const STEP = 48;
/** What is kept of a chat: what somebody saw at work, the rows whose turn is not folded any more, and how it stood when it was looked at last: whether it was in sight, and which answer of the PC had come (`told`). `since`: the one that was asked for last before they came back to it. */
interface Kept { key: string | null; watched: Watched | null; touched: Set<string>; isSeen: boolean; told: number; since: number }
/** The turn that somebody has just opened, which is there down to the row that this entry is in. */
interface Comes { turn: string; to: string }
/** The last row that is there of a turn that was just opened; -1 where all is. */
const endOf = (lines: readonly Line[], comes: Comes | null): number => comes ? lines.findIndex(({ row, within }) => within === comes.turn && isIn(row, comes.to)) : -1;
/** Without what is still to come of it. */
function hereOf(lines: Line[], comes: Comes | null): Line[] {
  const end = endOf(lines, comes);
  return end < 0 ? lines : lines.filter(({ within }, i) => i <= end || within !== comes!.turn);
}

/**
 * The rows of the chat `key` as they stand there: what led to the last words of a turn that is over is one line, but for what
 * somebody saw at work, or opened something in. `own` are the newest ones, and `further` those around what was found further up.
 * `isSeen`: the chat is in sight. `told`: which answer to what is new the PC gave last, and `asked` which it was asked for last.
 * What somebody does with a turn is kept by an entry in it, whatever comes in above or below. `settle` is told before each step.
 */
export function useFolds({ key, own, further, isSeen, told, asked, nameOf, settle, ...stands }: Omit<Seen, "looks"> & { key: string | null; own: readonly Row[]; further: readonly Row[] | undefined; isSeen: boolean; told: number; asked: () => number; nameOf: (row: Row) => string; settle: () => unknown }): {
  further: Line[] | undefined; own: Line[]; /** Opens the turn that a line stands for, or closes it. */ toggle: (turn: TurnRow) => void; /** Opens the turn that an entry is folded in, and all of it is there at once. */ open: (entry: string) => void; /** Somebody opened something in this row: its turn is not folded any more. */ touch: (row: string) => void;
} {
  const [opened, setOpened] = useState<{ key: string | null; ids: ReadonlySet<string> }>({ key: null, ids: new Set() }), [comes, setComes] = useState<Comes | null>(null), kept = useRef<Kept>(null!);
  // the turn in which they left the chat is open when they come back
  if (opened.key !== key) { const left = key === null ? undefined : leftAt(key); setOpened({ key, ids: new Set(left === undefined ? [] : [left]) }); }
  if (kept.current?.key !== key) kept.current = { key, watched: null, touched: new Set(), isSeen, told: 0, since: 0 };
  const now = kept.current, at = (entry: string): number => own.findIndex((row) => row.kind !== "sent" && (isIn(row, entry) || nameOf(row) === entry));
  if (now.isSeen !== isSeen) { now.isSeen = isSeen; if (isSeen) now.since = asked(); }
  // until the PC has answered whoever comes to it, or back, nobody saw how what it tells came
  now.watched = watched(own, now.watched, { ...stands, looks: isSeen && now.told > now.since }, at);
  now.told = told;
  // its last turn goes on in what is left out: what are its last words here may be on the way to others
  if (further) for (const { id } of further.slice(Math.max(0, beginOf(further, further.length - 1)))) now.touched.add(id);
  const whole = wholeFrom(own, now.watched, at), isOpen = (id: string): boolean => opened.ids.has(id), isTouched = (id: string): boolean => now.touched.has(id);
  const turns = chatSettings.collapse === "updates", separate = (row: Row): Line => ({ row });
  const ownLines = useMemo(() => turns ? [...fold(own.slice(0, whole), isOpen, isTouched), ...own.slice(whole).map(separate)] : own.map(separate), [own, whole, opened, turns]);
  const furtherLines = useMemo(() => further && (turns ? fold(further, isOpen, isTouched) : further.map(separate)), [further, opened, turns]);
  const ownHere = useMemo(() => hereOf(ownLines, comes), [ownLines, comes]), furtherHere = useMemo(() => furtherLines && hereOf(furtherLines, comes), [furtherLines, comes]);
  useEffect(() => {
    if (!comes) return;
    const timer = setTimeout(() => {
      const lines = [ownLines, furtherLines ?? []].find((lines) => endOf(lines, comes) >= 0) ?? [], next = lines[endOf(lines, comes) + STEP];
      settle();
      flushSync(() => setComes(next?.within === comes.turn ? { ...comes, to: next.row.id } : null));
    });
    return () => clearTimeout(timer);
  }, [comes, ownLines, furtherLines, settle]);
  const toggle = useCallback((turn: TurnRow): void => {
    setOpened(({ key, ids }) => { const all = new Set(ids), own = idsOf(turn); if (turn.open) for (const id of own) all.delete(id); else all.add(own.at(-1)!); return { key, ids: all }; });
    setComes(turn.open || turn.way.length <= STEP ? null : { turn: turn.id, to: turn.way[STEP - 1]!.id });
  }, []);
  const open = useCallback((entry: string): void => { setOpened(({ key, ids }) => ({ key, ids: new Set(ids).add(entry) })); setComes(null); }, []);
  const touch = useCallback((row: string): void => { kept.current.touched.add(row); }, []);
  return { further: furtherHere, own: ownHere, toggle, open, touch };
}
