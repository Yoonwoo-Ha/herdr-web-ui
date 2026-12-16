import { plainLines, SOLID_RULE_RE } from "../../dialogs/shared.ts";
import { CODEX_QUEUE_HEADER_RE } from "../../dialogs/codex.ts";
import { shownAnswers } from "./codex-held-threads.ts";
import { CODEX_TURN_FOOTER, codexScreenParts, completedRowsMatch } from "./codex-screen-match.ts";
import { lastLine } from "./codex-steering.ts";

const STREAMING = /^(?:(?:← for agents|tab to queue message) · )?esc to interrupt(?: +⚠ \d+ warnings? · f2 to view)?$/;
const PANEL = /^• (?:Updated Plan$|(?:Edited|Added|Deleted) .+ \(\+\d+ -\d+\)$|Messages to be submitted after next tool call\b|WAITING$)/;
const EDITOR = /^[›»](?: Ask Codex to do anything)?$/;

/** The last visible reply to this prompt, while Codex shows its streaming footer. */
export function codexPreviewScreen(screen: string, prompt: string): string | null {
  const reply = streamingExchange(screen);
  return reply && completedRowsMatch(prompt, reply.prompt) ? reply.text : null;
}

export function streamingExchange(screen: string): { prompt: string; text: string | null } | null {
  if (screen.includes("│")) return null;
  const rows = plainLines(screen.trimEnd(), true);
  if (!STREAMING.test(rows.at(-1)?.trim() ?? "")) return null;
  const composer = lastLine(rows, row => /^[›»](?: |$)/.test(row));
  if (composer < 2 || composer < rows.length - 8) return null;
  const top = rows[composer - 1]!;
  const ruled = SOLID_RULE_RE.test(top);
  if (ruled) {
    if (rows[composer + 1] !== top || /^[›»] \d+\./.test(rows[composer]!)) return null;
  } else if (top || !EDITOR.test(rows[composer]!) || SOLID_RULE_RE.test(rows[composer + 1] ?? "")) return null;

  const body = rows.slice(0, ruled ? composer - 1 : composer);
  const queue = lastLine(body, row => CODEX_QUEUE_HEADER_RE.test(row));
  if (queue >= 0 && /^  ↳ /.test(body[queue + 1] ?? "") && body.slice(queue + 1).every(row => !row || row.startsWith("  "))) {
    body.length = queue;
  }
  const parts = codexScreenParts(body.join("\n"));
  const question = parts[lastLine(parts, part => part.prompt)];
  if (!question?.text.startsWith("› ") || !question.text.slice(2).trim()) return null;
  // Codex pins a single prompt row above a reply that scrolled off screen.
  // It can identify a running question, but those continuation rows have no reply prefix.
  if (parts.length === 1 && body[0]?.startsWith("› ") && body[1]?.startsWith("  ") && body[2]?.startsWith("  ")) {
    return { prompt: body[0].slice(2), text: null };
  }
  const last = parts.at(-1);
  if (!last || last.prompt || last.tool) return null;
  const block = last.text.trimEnd();
  const lines = block.split("\n");
  if (!block.startsWith("• ") || shownAnswers(block) !== block || CODEX_QUEUE_HEADER_RE.test(lines[0]!) || PANEL.test(lines[0]!)) return null;
  if (lines.some((row, i) => i > 0 && row && (!row.startsWith("  ") || CODEX_TURN_FOOTER.test(row)))) return null;
  const text = lines.map(row => row.slice(2)).join("\n").trimEnd();
  return text ? { prompt: question.text.slice(2), text } : null;
}
