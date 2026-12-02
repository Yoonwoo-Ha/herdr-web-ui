import { ANSI_RE, cleanLine, findLastIndex, finishPrompt, normalizeText, parseNumberedRows, sequentialRows, type ParsedPrompt } from "./shared.ts";

const TITLE = "Switch model?";
const COST = "Your next response will be slower and use more tokens";
const CACHE = /^This conversation is cached for the current model\. Switching to (.+) means the full history gets re-read\.$/;
const HINT = "Enter to confirm · Esc to cancel";

/**
 * Claude 2.1.330's numbered confirmation after /model in a conversation with history. `withoutFooter` takes off what
 * Claude draws under an open dialog (claude.ts withoutClaudeTasks: its rule and task list), which is not the dialog's.
 */
export function parseClaudeModelSwitch(screen: string, withoutFooter: (lines: string[]) => string[]): ParsedPrompt | null {
  const lines = withoutFooter(screen.replace(ANSI_RE, "").split(/\r?\n/).map(cleanLine).filter(Boolean));
  const head = findLastIndex(lines, (line) => line === TITLE);
  if (head < 1 || !/^▔{3,}/.test(lines[head - 1] ?? "")) return null;
  const hint = lines.findIndex((line, index) => index > head && line.startsWith("Enter to confirm"));
  if (hint < 0 || normalizeText(lines.slice(hint).join(" ")) !== HINT) return null;
  const rows = parseNumberedRows(lines, head + 1, hint);
  const [yes, no] = rows;
  if (!yes || !no || rows.length !== 2 || !sequentialRows(rows) || yes.selected === no.selected || yes.checked || no.checked) return null;
  const body = normalizeText(lines.slice(head + 1, yes.lineIndex).join(" "));
  const model = body.startsWith(`${COST} `) ? CACHE.exec(body.slice(COST.length + 1))?.[1] : undefined;
  const labels = rows.map((row) => normalizeText(`${row.label} ${row.description ?? ""}`));
  if (model === undefined || labels[0] !== `Yes, switch to ${model}` || labels[1] !== "No, go back") return null;
  return finishPrompt("claude", {
    kind: "menu", title: TITLE, question: TITLE, body,
    options: labels.map((label) => ({ label, description: null })), multi_select: false, custom_option_index: null,
  }, {
    responder: "claude-confirm", claudeModelSwitch: model,
    menuLabels: labels, selectedIndex: yes.selected ? 0 : 1,
    checkedOptionIndices: [], customMenuIndex: null, rejectWithEscapeIndex: null,
  });
}
