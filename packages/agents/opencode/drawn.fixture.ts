/** The box in which OpenCode 2 asks whether a tool may run, for properties that need hundreds of its screens: in the colours of the recorded ones (`permission.tsx` of its tui, 2.0 to 2.7). */
import { wrapped } from "../shown.fixture.ts";

/** Its text goes on in the next row behind these signs too (packages/native/src/utf8.zig of opentui). */
const PARTS = /[^\s\-/\\.,;:!?()[\]{}]*[\s\-/\\.,;:!?()[\]{}]?/g;
const on = (back: string, text: string): string => `\x1b[0m\x1b[38;2;238;238;238m\x1b[48;2;${back}m${text}\x1b[0m`, OUT = "10;10;10", BOX = "20;20;20", FOOT = "30;30;30", CHOSEN = "250;178;131";

export interface Pane { columns: number; rows: number; /** Somebody has the box fill the screen. */ fills?: boolean }

/**
 * The page of a session: what scrolls, an empty row, and under it the box, no higher than 15 rows. What has no room in the box is left out without a sign. It keeps its height in a lower pane
 * too, where its lower end is out of sight then. `isWhole`: all of what it asks is there, and `hasButtons`: the row that says what can be answered. `grows`: all of the box is, and more would make it higher.
 */
export function asks(title: string, about: string, { columns, rows: high, fills = false }: Pane): { screen: string; isWhole: boolean; hasButtons: boolean; grows: boolean } {
  const isNarrow = columns < 80, inner = columns - 5, named = title ? wrapped(title, inner - 7, PARTS) : [], rows = about.split("\n").flatMap((line) => wrapped(line, inner - 5, PARTS));
  const above = 3 + named.length, under = isNarrow ? 6 : 4, height = fills ? high - 2 : Math.min(15, above + rows.length + under), room = Math.max(0, height - above - under);
  const row = (back: string, text: string): string => `${on(OUT, "  ")}${on(BOX, "┃")}${text}${on(back, " ".repeat(Math.max(0, inner - Bun.stringWidth(Bun.stripANSI(text)))))}${on(OUT, "  ")}`, foot = (text = ""): string => row(FOOT, on(FOOT, `  ${text}`));
  const buttons = `${["Allow once", "Always allow", "Reject"].map((label, at) => on(at === 0 ? CHOSEN : FOOT, ` ${label} `)).join(on(FOOT, " "))}`, keys = `ctrl+f ${fills ? "minimize" : "fullscreen"}  ⇆ select  enter confirm`;
  const box = [
    ...["", "  △ Permission required", ...named.map((words, at) => `    ${at === 0 ? "→" : " "} ${words}`), "", ...Array.from({ length: room }, (_, at) => `  ${rows[at] ?? ""}`), ""].map((text) => row(BOX, on(BOX, text))),
    foot(), row(FOOT, `${on(FOOT, "  ")}${buttons}${isNarrow ? "" : on(FOOT, `   ${keys}`)}`), ...isNarrow ? [foot(), foot(keys)] : [], foot(),
  ];
  const page = [...Array<string>(Math.max(0, high - 2 - box.length)).fill("  Here it comes."), "", ...box, ""].slice(0, high);
  const seen = page.filter((line) => line.includes("┃")).length;
  return { screen: page.join("\n"), isWhole: rows.length <= room, hasButtons: seen >= box.length - (isNarrow ? 3 : 1), grows: !fills && height < 15 && seen === box.length };
}
