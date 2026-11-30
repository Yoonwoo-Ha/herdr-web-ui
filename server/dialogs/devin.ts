import type { DialogReader } from "./registry.ts";
import { ANSI_RE, type ParsedPrompt, cleanLine, joinWrapped, screenWidth } from "./shared.ts";
import { folderTrustPrompt, trustRows } from "./trust.ts";

/**
 * Devin's folder trust, drawn under the shell's line at start in a folder not yet trusted (3000.12.43), while herdr
 * reports Devin at rest:
 *
 *    ✱ Do you trust the authors of this directory?
 *      For security, devin should not be run in directories with untrusted content.
 *
 *    ~/scratch/devin
 *
 *    ❭ 1 Yes, trust
 *      2 No, exit
 *
 *    ↑↓ select · ↵ confirm · esc cancel
 *
 * The hint ends the screen: once Devin has gone, the shell's line comes under it. A narrow pane wraps the hint, even
 * inside a word.
 */
const DEVIN_TRUST_HINT_RE = /^↑↓\s*select\s*·\s*↵\s*confirm\s*·\s*esc\s*cancel$/i;
const DEVIN_TRUST_QUESTION_RE = /^(?:✱\s*)?Do you trust\b/i;
const DEVIN_TRUST_ROW_RE = /^([❭❯›>])?\s*(\d)\s+(\S.*)$/;

function paragraphStart(lines: readonly string[], end: number): number {
  let start = end;
  while (start > 0 && lines[start - 1] !== "") start -= 1;
  return start;
}

function lastShown(lines: readonly string[], from: number): number {
  let at = from;
  while (at >= 0 && lines[at] === "") at -= 1;
  return at;
}

export function parseDevinTrust(screen: string): ParsedPrompt | null {
  const raw = screen.replace(ANSI_RE, "").split(/\r?\n/);
  const lines = raw.map(cleanLine);
  const last = lastShown(lines, lines.length - 1);
  if (last < 0) return null;
  const hintRows = DEVIN_TRUST_HINT_RE.test(lines[last]!) ? 1
    : last > 0 && [" ", ""].some((glue) => DEVIN_TRUST_HINT_RE.test(`${lines[last - 1]}${glue}${lines[last]}`)) ? 2 : 0;
  if (hintRows === 0) return null;

  const rowsEnd = lastShown(lines, last - hintRows);
  const rowsStart = paragraphStart(lines, rowsEnd);
  const shown = lines.slice(rowsStart, rowsEnd + 1);
  const rows = shown.flatMap((line, index) => {
    const row = DEVIN_TRUST_ROW_RE.exec(line);
    return row !== null && row[2] === String(index + 1) ? [{ marked: row[1] !== undefined, label: row[3]! }] : [];
  });
  const named = rows.length === shown.length ? trustRows(rows.map((row) => row.label)) : null;
  const marked = rows.flatMap((row, index) => (row.marked ? [index] : []));
  if (named === null || marked.length !== 1) return null;

  const folderEnd = lastShown(lines, rowsStart - 1);
  const folderStart = paragraphStart(lines, folderEnd);
  const questionEnd = lastShown(lines, folderStart - 1);
  const questionStart = paragraphStart(lines, questionEnd);
  // the question, on as many rows as the pane wraps it onto, then Devin's words on it
  const asked = lines.slice(questionStart, questionEnd + 1).findIndex((line) => line.endsWith("?")) + questionStart;
  if (folderEnd < 0 || questionEnd < 0 || !DEVIN_TRUST_QUESTION_RE.test(lines[questionStart] ?? "") || asked < questionStart || asked === questionEnd) return null;
  return folderTrustPrompt("devin", "devin-trust", {
    // a long path wraps with nothing marking where, so its rows stay rows
    folder: lines.slice(folderStart, folderEnd + 1).join("\n"),
    note: joinWrapped(raw.slice(asked + 1, questionEnd + 1), screenWidth(raw)),
    ...named,
    selectedIndex: marked[0]!,
  });
}

export const readers: readonly DialogReader[] = [{
  id: "devin-trust",
  agents: ["devin"],
  priority: 10,
  reread: "before-commit",
  list: "none",
  parse(screen) {
    return parseDevinTrust(screen);
  },
}];
