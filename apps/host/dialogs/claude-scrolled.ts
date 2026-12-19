import type { DialogReader } from "./registry.ts";
import { ANSI_RE, findLastIndex, finishPrompt, own, type ParsedPrompt } from "./shared.ts";

/**
 * Claude Code's fullscreen view scrolled up while a dialog waits below it (a question, an approval): no reader sees the
 * dialog, and a pill over the last rows says so, `Waiting for your answer · fn+↓ to scroll` on macOS and
 * `Waiting for your answer (ctrl+end) ↓` on Windows (2.1.352). A session's labelled rule may follow it.
 */
/** Ctrl+End as the terminal sends it: herdr's send-keys names no End key, so it goes as text */
const CTRL_END = "\u001b[1;5F";
const CLAUDE_SCROLLED_ASK_RE = /Waiting for your answer (?:· \S+ to scroll|\(\S+\) ↓)/;

/** the card for a dialog scrolled out of view: its one option brings the dialog back, and the dialog's own card follows */
export function parseClaudeScrolledAsk(screen: string): ParsedPrompt | null {
  const shown = screen.replace(ANSI_RE, "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // the pill's row ends the screen, under it a rule at most: an input box or anything else under it is no scrolled view
  const pill = findLastIndex(shown, (line) => !/^─.*─$/.test(line));
  if (pill < 0 || pill < shown.length - 2 || !CLAUDE_SCROLLED_ASK_RE.test(shown[pill]!)) return null;
  return finishPrompt("claude", {
    kind: "menu", title: own("Waiting for your answer"), question: own("The question is out of view in the terminal."), body: null,
    options: [{ label: own("Show the question"), description: null }], multi_select: false, custom_option_index: null,
  }, {
    responder: "claude-scrolled", menuLabels: ["Show the question"], selectedIndex: -1,
    checkedOptionIndices: [], customMenuIndex: null, rejectWithEscapeIndex: null,
    optionSteps: [[{ text: CTRL_END }]],
  }, { body: null });
}

export const readers: readonly DialogReader[] = [
  {
    id: "claude-scrolled", agents: ["claude"], priority: 80,
    reread: "none", list: "none",
    parse: (screen) => parseClaudeScrolledAsk(screen),
  },
];
