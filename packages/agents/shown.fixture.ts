/** For tests of what a card shows of a command: how a terminal draws that, and whether a card has all of it. */

/** As much of the beginning of a text as has room in so many columns: a letter may take two, and one at least stands there. */
function fitting(text: string, columns: number): string {
  let kept = "", width = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) { width += Bun.stringWidth(segment); if (kept && width > columns) break; kept += segment; }
  return kept;
}
/** The words of a line as a terminal wraps them at `columns`: behind a blank and behind what else `parts` ends a part with, and in the midst of one that is wider than a row. */
export function wrapped(line: string, columns: number, parts = /[^ ]* *|$/g): string[] {
  const rows = [""];
  for (const part of line.match(parts) ?? []) {
    let rest = part;
    if (rows.at(-1) && Bun.stringWidth(rows.at(-1)! + rest.trimEnd()) > columns) rows.push("");
    while (Bun.stringWidth(rest.trimEnd()) > columns) { const row = fitting(rest, columns); rows.splice(-1, 1, rows.at(-1)! + row, ""); rest = rest.slice(row.length); }
    rows[rows.length - 1] += rest;
  }
  return rows.map((row) => row.trimEnd());
}

/**
 * Whether `shown` has each line of the command, set in as it is and with no other line on its rows: a terminal may break a line
 * further, at a blank or in the midst of a word, but two that are drawn as one, or a word that is drawn as two, are another command.
 * Empty lines count for nothing.
 */
export function shows(shown: string | null, command: string): boolean {
  const rows = (shown ?? "").split("\n").filter((row) => row.trim()), lines = command.split("\n").filter((line) => line.trim());
  let at = 0;
  return lines.every((line) => {
    let rest = line.trimEnd();
    if (!rows[at] || !rest.startsWith(rows[at]!.trimEnd())) return false;
    rest = rest.slice(rows[at++]!.trimEnd().length).trimStart();
    for (; rest && at < rows.length && rest.startsWith(rows[at]!.trim()); at++) rest = rest.slice(rows[at]!.trim().length).trimStart();
    return !rest;
  }) && at === rows.length;
}
