import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudePasteCut, claudePasteMatches, claudeTallScreen } from "../agents/claude/claude-input.ts";
import { claudeBox } from "./claude-box.ts";

const fixtures = join(import.meta.dir, "../fixtures");
const RULE = /^─{8,}/;

/** Every recorded screen of a Claude that waits for a person: its cards, questions, reviews and lists. */
const cards = readdirSync(fixtures).filter((name) => /^claude-.*\.(txt|ansi)$/.test(name)).map((name) => ({
  name, rows: Bun.stripANSI(readFileSync(join(fixtures, name), "utf8")).replace(/\r/g, "").trimEnd().split("\n"),
})).filter(({ rows }) => claudeBox(rows.join("\n"), null, undefined) === "waits");

/** What a person would have to send for these rows to be that message in Claude's box. */
const typed = (rows: string[]): string => rows.map((row, at) => at === 0 ? row.replace(/^\s*❯ ?/, "").replace(/^ {2}/, "") : row.replace(/^ {2}/, "")).join("\n");

/** Whether a pane that shows only the last `height` of `rows` takes them for `sent`: its end alone, and with the rows above. */
function low(rows: string[], height: number, sent: string): { end: boolean; whole: boolean } {
  const live = rows.slice(-height).join("\n");
  if (claudePasteCut(live, sent) === null) return { end: false, whole: false };
  const tall = claudeTallScreen(live, rows.join("\n"));
  return { end: true, whole: tall !== null && claudePasteMatches(tall, sent) };
}

describe("a card whose first rows left a low pane", () => {
  it("is never our message, though the message is every row of it down to its last line", () => {
    let ends = 0;
    const taken: string[] = [];
    for (const { name, rows } of cards) for (let height = 2; height <= rows.length; height++) {
      const top = rows.length - height, last = rows.findLastIndex((row) => RULE.test(row.trim()));
      const chosen = rows.findLastIndex((row, at) => at < last && /^\s*❯/.test(row));
      for (const from of new Set([top, chosen])) {
        if (from < 0 || from >= last || last <= top) continue;
        const { end, whole } = low(rows, height, typed(rows.slice(from, last)));
        if (end) ends++;
        if (whole) taken.push(`${name}, ${height} rows`);
      }
    }
    expect(cards.length).toBeGreaterThan(50);
    // the rows on the screen alone do pass for the message's end
    expect(ends).toBeGreaterThan(200);
    expect(taken).toEqual([]);
  });

  it("is told from the same rows in Claude's own box by its first row, which the rows above bring back", () => {
    const rule = "─".repeat(100), rows = ["  ❯ 1. Submit answers", "    2. Cancel"], sent = typed(rows.map((row) => row.slice(2)));
    const box = [rule, "❯ 1. Submit answers", "  2. Cancel", rule, "  ? for shortcuts"];
    expect(low(box, 4, sent)).toEqual({ end: true, whole: true });
    expect(low([rule, "Ready to submit your answers?", "", ...box.slice(1)], 4, sent)).toEqual({ end: true, whole: false });
  });
});
