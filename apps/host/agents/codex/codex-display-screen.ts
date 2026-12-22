import { FOOTER, WORKING, lastLine } from "./codex-steering.ts";
import { askedOf, type Candidate, CODEX_TURN_FOOTER, completedRowsMatch, completedTurnOf, footedAnswer, footedView, lastTurnOf, promptKey, turnOf } from "./codex-screen-match.ts";
import { record, string } from "./codex-transcript-parser.ts";
import { tipStripped } from "./tip/codex-tip.ts";
import { CODEX_QUEUE_HEADER_RE } from "../../dialogs/codex.ts";
import { SOLID_RULE_RE } from "../../dialogs/shared.ts";
import { SHORTCUTS } from "./codex-display-status.ts";
import { streamingExchange } from "./codex-preview-screen.ts";

/** The side column's top row since Codex 0.171: its tabs, each with a "×", then "+" ("+  ›" from 0.177). */
const SIDE_TABS = /^ \S.* × .*\+(?: {2}›)?$/;

export function codexSidebarVisible(screen: string): boolean {
  if (!screen.includes("│")) return false;
  const rows = screen.trimEnd().split("\n");
  // a real side column reaches down to the last row; a quoted one ends above the editor
  const tabs = lastLine(rows, row => SIDE_TABS.test(row.split("│")[1]?.trimEnd() ?? ""));
  if (tabs >= 0 && rows.slice(tabs).every(row => row.includes("│"))) return true;
  return rows.slice(-7).some(row => row.includes("│") &&
    (row.includes("Side from main thread") || row.includes("Ask a follow-up question") || row.includes("^/ for side")));
}

interface Columns { main: string; side: string; focus: "main" | "side" }

/** The two editors in a split Codex TUI share one PID. Only the focused editor shows its placeholder. */
export function codexColumns(screen: string): Columns | null {
  const rows = screen.trimEnd().split("\n");
  const left: string[] = [], right: string[] = [];
  for (const line of rows) {
    const cells = line.split("│");
    if (cells.length !== 2 && line.trim()) return null;
    left.push(cells[0]!.trimEnd());
    right.push((cells[1] ?? "").trimEnd());
  }
  if (SIDE_TABS.test(right[0]!)) return tabbedColumns(left, right);
  const composer = lastLine(right, row => /^[›»]/.test(row));
  if (composer < 0 || composer < rows.length - 7) return null;
  const footer = right.at(-1)?.trim() ?? "";
  const side = /^Side from main thread · .*to switch/.test(footer)
    && /^[›»] Ask a follow-up question$/.test(right[composer]!) && /^[›»]$/.test(left[composer]!);
  const main = left.at(-1)?.includes("for side") && /^[›»] Ask Codex to do anything$/.test(left[composer]!)
    && /^[›»]$/.test(right[composer]!);
  if (!side && !main) return null;
  if (side) right.pop();
  right[composer] = "›";
  return { main: left.join("\n"), side: right.join("\n"), focus: side ? "side" : "main" };
}

/** Codex 0.171 to 0.179 give each column a status line of its own height, so the two editors can be on different
 * rows, and keep the hint row blank under the column without focus. Any other pairing tells no focus. */
function tabbedColumns(left: string[], right: string[]): Columns | null {
  const editor = (cells: string[]) => lastLine(cells, row => /^[›»]/.test(row));
  const main = editor(left), side = editor(right);
  if (main < 0 || side < 0 || Math.min(main, side) < left.length - 7) return null;
  const focused = (cells: string[], at: number, placeholder: string) =>
    cells[at]!.slice(1) === " " + placeholder && SHORTCUTS.test(cells.at(-1)!.trim());
  const idle = (cells: string[], at: number) => cells[at]!.length === 1 && cells.at(-1) === "";
  const onSide = focused(right, side, "Ask a follow-up question") && idle(left, main);
  if (!onSide && !(focused(left, main, "Ask Codex to do anything") && idle(right, side))) return null;
  if (onSide) right.pop();
  right[0] = "";
  right[side] = "›";
  return { main: left.join("\n"), side: right.join("\n"), focus: onSide ? "side" : "main" };
}

export function completedExchange(screen: string, candidates: Candidate[]) {
  const shown = footedAnswer(footedView(tipStripped(screen, candidates) ?? screen));
  if (!shown) return null;
  const question = shown.rows.join("\n");
  // A side thread inherits the parent's prompts. Only its open turn can still be streaming this reply.
  if (candidates.some(item => turnOf(item) === true && completedRowsMatch(runningQuestion(item) ?? "", question))) return null;
  const matches = candidates.filter(item => {
    const last = lastTurnOf(item);
    return last?.asked && last.answer && completedTurnOf(item) === last.turn
      && completedRowsMatch(last.asked, question) && completedRowsMatch(last.answer, shown.text);
  });
  return matches.length === 1 ? matches[0] : null;
}

/** A running turn may already have saved its question, even before it writes an answer. */
export function runningQuestion(candidate: Candidate): string | null {
  const lines = candidate.text.split("\n");
  let question: string | null = null;
  let turn: string | null = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (!line.includes('"event_msg"')) continue;
    const entry = record(JSON.parse(line));
    if (entry.type !== "event_msg") continue;
    const payload = record(entry.payload);
    if (payload.type === "task_complete" || payload.type === "turn_complete" || payload.type === "turn_aborted"
      || payload.type === "user_message" && !turn) return null;
    if (payload.type === "task_started" || payload.type === "turn_started") return turn && turn === payload.turn_id ? question : null;
    const item = record(payload.item);
    if (payload.type !== "item_completed" || item.type !== "UserMessage") continue;
    if (turn || !Array.isArray(item.content) || !item.content.every(part => ["input_text", "text"].includes(string(record(part).type)))) return null;
    turn = string(payload.turn_id);
    question = item.content.map(part => string(record(part).text)).join("");
  }
  return null;
}

export function activeExchange(screen: string, candidates: Candidate[]): Candidate | null {
  const rows = screen.split("\n").map(line => line.trimEnd()).filter(Boolean);
  const composer = lastLine(rows, row => /^[›»]/.test(row));
  if (composer < 2 || !/^[›»](?: Ask Codex to do anything)?$/.test(rows[composer]!) ||
    !rows.slice(composer + 1).some(row => FOOTER.test(row.trim()))) return null;
  const ruled = SOLID_RULE_RE.test(rows[composer - 1]!);
  if (ruled && rows[composer - 1] !== rows[composer + 1]) return null;
  const last = composer - (ruled ? 2 : 1);
  let tip = last;
  while (tip > 0 && /^ {4}\S/.test(rows[tip]!)) tip--;
  const status = /^  └ Tip: \S/.test(rows[tip]!) ? tip - 1 : last;
  const waiting = status > 0 && WORKING.test(rows[status]!);
  const streaming = waiting ? null : streamingExchange(screen);
  let question = streaming?.prompt;
  let possiblyPinned = streaming?.text === null;
  if (waiting) {
    const start = lastLine(rows.slice(0, status), row => /^› /.test(row));
    if (start < 0) return null;
    let end = start + 1;
    while (end < status && rows[end]!.startsWith("  ")) end++;
    if (rows.slice(end, status).some(row => !/^(?:• \S|  )/.test(row) || /^\s*↳/.test(row)
      || CODEX_TURN_FOOTER.test(row) || CODEX_QUEUE_HEADER_RE.test(row) || WORKING.test(row))) return null;
    question = rows.slice(start, end).join("\n").slice(2);
    possiblyPinned = start === 0 && end < status;
  }
  if (!question?.trim()) return null;
  const matches = candidates.filter(candidate => askedOf(candidate).some(asked => possiblyPinned
    ? promptKey(asked).startsWith(promptKey(question)) : completedRowsMatch(asked, question)));
  if (matches.length !== 1 || turnOf(matches[0]!) !== true) return null;
  const asked = runningQuestion(matches[0]!);
  return asked && completedRowsMatch(asked, question) ? matches[0]! : null;
}
