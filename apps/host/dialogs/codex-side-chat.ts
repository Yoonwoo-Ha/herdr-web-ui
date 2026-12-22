import { codexBoxShown } from "./codex.ts";
import { findLastIndex } from "./shared.ts";

/** The side column's top row since Codex 0.171: its tabs, each with a "×", then "+" ("+  ›" from 0.177). */
export const SIDE_TABS = /^ \S.* × .*\+(?: {2}›)?$/;
const tabsRow = (rows: string[]): number => findLastIndex(rows, (row) => SIDE_TABS.test(row.split("│")[1]?.trimEnd() ?? ""));

export function codexSidebarVisible(screen: string): boolean {
  if (!screen.includes("│")) return false;
  const rows = screen.trimEnd().split("\n");
  // a real side column reaches down to the last row; a quoted one ends above the editor
  const tabs = tabsRow(rows);
  if (tabs >= 0 && rows.slice(tabs).every(row => row.includes("│"))) return true;
  return rows.slice(-7).some(row => row.includes("│") &&
    (row.includes("Side from main thread") || row.includes("Ask a follow-up question") || row.includes("^/ for side")));
}

/** A screen by its columns, each with an input box of its own. `front`: the one that takes the keys, null when that is not certain. */
export interface BoxColumns { readonly main: string; readonly side: string; readonly front: "main" | "side" | null }

/** The last row of the main column, only while its box takes the keys: `? for shortcuts · ctrl+/ for side`, or that key alone over a draft. */
const FOR_SIDE = /(?:^ {2}| · )\S+ for side(?: {2,}|$)/;

/** A row's two halves, by the place of the line between them on the screen: a message or an answer may hold a `│` too. */
function halves(row: string, column: number): [string, string] {
  for (let at = row.indexOf("│"); at >= 0; at = row.indexOf("│", at + 1)) {
    if (Bun.stringWidth(row.slice(0, at)) === column) return [row.slice(0, at).trimEnd(), row.slice(at + 1).trimEnd()];
  }
  return ["", ""];
}

/**
 * The two columns of a Codex with a Side Chat open (recorded: 0.171.0 to 0.179.0). Without one the whole screen is the
 * main one. The keys go to the side when the main box is there and its column's last row is blank. An approval or a list in
 * the place of that box may have them, and so may the box itself over another last row (its shortcuts, a shell command):
 * then nothing is certain.
 */
export function codexColumnsOf(screen: string): BoxColumns {
  const rows = screen.trimEnd().split("\n"), tabs = tabsRow(rows);
  // the line between the columns reaches the last row; in a message or an answer that shows such a screen it does not
  if (!codexSidebarVisible(screen) || !rows.at(-1)!.includes("│")) return { main: screen, side: "", front: "main" };
  if (tabs < 0) return { main: "", side: "", front: null };
  const column = Bun.stringWidth(rows[tabs]!.split("│")[0]!), cut = rows.slice(tabs).map((row) => halves(row, column));
  const main = cut.map(([left]) => left).join("\n"), side = cut.map(([, right]) => right).join("\n");
  const foot = cut.at(-1)![0];
  return { main, side, front: FOR_SIDE.test(foot) ? "main" : foot === "" && codexBoxShown(main) ? "side" : null };
}
