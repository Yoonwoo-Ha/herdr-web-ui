/**
 * The text in an agent's input box, read from a pane's ANSI screen independently of the host's own parsers, so the suite
 * does not grade the host with its own reading. Faint text is left out: a placeholder or suggestion drawn dim or gray is
 * not something typed in the box.
 */
import type { AgentKind } from "./agents.ts";

interface Cell { readonly char: string; readonly faint: boolean }

const ESC = "\u001b", BEL = "\u0007";
const CSI = new RegExp(`^${ESC}\\[([0-9;:?]*)([A-Za-z])`, "u");
const OSC = new RegExp(`^${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "u");

function gray(r: number, g: number, b: number): boolean {
  return Math.max(r, g, b) - Math.min(r, g, b) < 12 && r >= 64 && r <= 180;
}

/** Each screen row as its characters, with whether each was drawn faint (dim, bright black or a mid gray). */
export function ansiRows(ansi: string): Cell[][] {
  return ansi.split("\n").map((line) => {
    const cells: Cell[] = [];
    let dim = false, fgFaint = false;
    for (let i = 0; i < line.length;) {
      if (line[i] === "\u001b") {
        const csi = CSI.exec(line.slice(i));
        if (csi) {
          if (csi[2] === "m") {
            const codes = (csi[1] || "0").split(/[;:]/u).map(Number);
            for (let c = 0; c < codes.length; c++) {
              const code = codes[c]!;
              if (code === 0) { dim = false; fgFaint = false; }
              else if (code === 2) dim = true;
              else if (code === 22) dim = false;
              else if (code === 39) fgFaint = false;
              else if (code === 90) fgFaint = true;
              else if ((code >= 30 && code <= 37) || (code >= 91 && code <= 97)) fgFaint = false;
              else if (code === 38 && codes[c + 1] === 2) { fgFaint = gray(codes[c + 2]!, codes[c + 3]!, codes[c + 4]!); c += 4; }
              else if (code === 38 && codes[c + 1] === 5) { const n = codes[c + 2]!; fgFaint = n === 8 || (n >= 240 && n <= 250); c += 2; }
              else if (code === 48 && codes[c + 1] === 2) c += 4;
              else if (code === 48 && codes[c + 1] === 5) c += 2;
            }
          }
          i += csi[0].length;
          continue;
        }
        const osc = OSC.exec(line.slice(i));
        i += osc ? osc[0].length : 2;
        continue;
      }
      if (line[i] === "\r") { i++; continue; }
      const char = String.fromCodePoint(line.codePointAt(i)!);
      cells.push({ char, faint: dim || fgFaint });
      i += char.length;
    }
    return cells;
  });
}

const plain = (row: Cell[]): string => row.map((cell) => cell.char).join("");
const typed = (row: Cell[]): string => row.map((cell) => (cell.faint ? " " : cell.char)).join("");
const isRule = (text: string): boolean => /^─{20,}$/u.test(text.trim());

/** The rows of the input box on the screen, or null when the screen shows no input box (a dialog, or the agent gone). */
function boxRows(kind: AgentKind, rows: Cell[][]): Cell[][] | null {
  const texts = rows.map(plain);
  if (kind === "opencode") {
    const bottom = texts.findLastIndex((text) => /^\s*╹▀/u.test(text));
    if (bottom < 0) return null;
    let top = bottom;
    while (top > 0 && /^\s*┃/u.test(texts[top - 1]!)) top--;
    // the box's last row is its status line (agent and model)
    const inside = rows.slice(top, bottom - 1).map((row) => {
      const bar = plain(row).indexOf("┃");
      return row.slice(bar + 3);
    });
    return inside;
  }
  const rules = texts.flatMap((text, index) => (isRule(text) ? [index] : []));
  if (rules.length < 2) return null;
  const end = rules.at(-1)!, start = rules.at(-2)!;
  const inside = rows.slice(start + 1, end);
  if (kind === "claude") {
    if (inside.length === 0 || !plain(inside[0]!).startsWith("❯")) return null;
    return inside.map((row) => row.slice(2));
  }
  if (kind === "codex") {
    if (inside.length === 0 || !plain(inside[0]!).startsWith("›")) return null;
    return inside.map((row) => row.slice(2));
  }
  return inside;
}

/** The text typed in the input box, its rows joined by newlines and trimmed at each row's end, or null when no box shows. */
export function boxText(kind: AgentKind, ansi: string): string | null {
  const rows = boxRows(kind, ansiRows(ansi));
  if (rows === null) return null;
  const lines = rows.map((row) => typed(row).trimEnd());
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines.join("\n");
}
