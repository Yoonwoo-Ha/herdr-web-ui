import type { Token } from "./highlight.ts";
import { ROLES, type Runs, type SyntaxRole } from "./highlightRuns.ts";

/** A highlighted text: run `i` ends before character `ends[i]` and has the role `ROLES[roles[i]]`. */
export interface Colours {
  source: string;
  ends: Uint32Array;
  roles: Uint8Array;
}

/** What turned one text into another: characters `start` to `oldEnd` became `start` to `end`. */
export interface TextEdit {
  start: number;
  oldEnd: number;
  end: number;
}

/** A longer line is drawn as one text without colours: a minified file would be thousands of elements in one row. */
export const COLOURED_LINE_CHARS = 5_000;

export function coloursOf(source: string, runs: Runs): Colours {
  const ends = new Uint32Array(runs.lengths.length);
  let at = 0;
  for (let i = 0; i < ends.length; i++) ends[i] = at += runs.lengths[i]!;
  return { source, ends, roles: runs.roles };
}

const splitsPair = (text: string, at: number): boolean =>
  at > 0 && at < text.length && (text.charCodeAt(at) & 0xfc00) === 0xdc00 && (text.charCodeAt(at - 1) & 0xfc00) === 0xd800;

/** Equal texts are compared this many characters at a time: one by one, a long file would cost each key a millisecond. */
const COMPARED_CHARS = 1_024;

export function editBetween(from: string, to: string): TextEdit {
  if (from === to) return { start: to.length, oldEnd: from.length, end: to.length };
  const shorter = Math.min(from.length, to.length);
  let start = 0;
  while (start + COMPARED_CHARS <= shorter && from.slice(start, start + COMPARED_CHARS) === to.slice(start, start + COMPARED_CHARS)) start += COMPARED_CHARS;
  while (start < shorter && from.charCodeAt(start) === to.charCodeAt(start)) start += 1;
  let same = 0;
  while (same + COMPARED_CHARS <= shorter - start && from.slice(from.length - same - COMPARED_CHARS, from.length - same) === to.slice(to.length - same - COMPARED_CHARS, to.length - same)) same += COMPARED_CHARS;
  while (same < shorter - start && from.charCodeAt(from.length - 1 - same) === to.charCodeAt(to.length - 1 - same)) same += 1;
  // an emoji changed for another may share half of its surrogate pair: neither half stands alone
  if (splitsPair(to, start) || splitsPair(from, start)) start -= 1;
  if (same > 0 && (splitsPair(to, to.length - same) || splitsPair(from, from.length - same))) same -= 1;
  return { start, oldEnd: from.length - same, end: to.length - same };
}

export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  return starts;
}

function runAt({ ends }: Colours, at: number): number {
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ends[middle]! <= at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Characters `from` to `to` of `text`, one line of it, in the colours of the text `edit` was made to. What was typed
 * has no colours yet: inside a comment or a string it takes that one's, elsewhere it is plain.
 */
export function editedLine(colours: Colours, edit: TextEdit, text: string, from: number, to: number): Token[] {
  if (from >= to) return [];
  if (to - from > COLOURED_LINE_CHARS) return [{ text: text.slice(from, to), role: null }];
  const tokens: Token[] = [];
  const add = (start: number, end: number, role: SyntaxRole | null): void => {
    if (start >= end) return;
    const last = tokens.at(-1);
    if (last !== undefined && last.role === role) last.text += text.slice(start, end);
    else tokens.push({ text: text.slice(start, end), role });
  };
  /** Characters `start` to `end`, which are the coloured text's own `shift` characters further on. */
  const kept = (start: number, end: number, shift: number): void => {
    for (let at = start, run = runAt(colours, start + shift); at < end; run++) {
      const stop = run < colours.ends.length ? Math.min(end, colours.ends[run]! - shift) : end;
      add(at, stop, ROLES[colours.roles[run] ?? 0] ?? null);
      at = stop;
    }
  };
  kept(from, Math.min(to, edit.start), 0);
  const typed = Math.max(from, edit.start);
  if (typed < Math.min(to, edit.end)) {
    const before = typed === edit.start && edit.start > from ? ROLES[colours.roles[runAt(colours, edit.start - 1)] ?? 0] ?? null : null;
    add(typed, Math.min(to, edit.end), before === "comment" || before === "string" ? before : null);
  }
  kept(Math.max(from, edit.end), to, edit.oldEnd - edit.end);
  return tokens;
}
