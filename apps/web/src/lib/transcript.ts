export type TranscriptRole = "user" | "agent" | "status";

export interface TranscriptMessage {
  role: TranscriptRole;
  text: string;
}

/** Full-width rules agent TUIs draw between turns (Claude Code separators). */
const RULE_LINE = /^[─━═]{6,}$/;
const USER_LINE = /^❯\s?/;
/**
 * Chrome the TUI repaints every turn — model/cwd line, context meters, mode
 * footers, turn metadata (✳ Brewed for…, ※ recap).
 */
const STATUS_LINE =
  /^(?:\[[^\]]*\]\s*│|⏵|⣾|█|Context\s|Usage\s|[·•]\s*\d+\s*shell|✳|※)/;

export function toTranscriptMessages(text: string): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [];
  let pending: { role: TranscriptRole; lines: string[] } | null = null;

  const flush = (): void => {
    if (pending === null) return;
    // agent output is split on blank lines: a conversation tail without ❯
    // separators would otherwise render as one giant log panel instead of
    // chat-sized bubbles (chrome stays grouped — it has no blank lines)
    if (pending.role === "agent") {
      let chunk: string[] = [];
      const emit = (): void => {
        const body = chunk.join("\n").replace(/^\n+|\n+$/g, "");
        if (body.length > 0) messages.push({ role: "agent", text: body });
        chunk = [];
      };
      for (const line of pending.lines) {
        if (line.trim().length === 0) emit();
        else chunk.push(line);
      }
      emit();
    } else {
      const body = pending.lines.join("\n").replace(/^\n+|\n+$/g, "");
      if (body.length > 0) messages.push({ role: pending.role, text: body });
    }
    pending = null;
  };

  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\r$/, "").trimEnd();
    if (RULE_LINE.test(line.trim())) {
      flush();
      continue;
    }
    if (USER_LINE.test(line.trim())) {
      flush();
      const prompt = line.trim().replace(USER_LINE, "").trim();
      if (prompt.length > 0) messages.push({ role: "user", text: prompt });
      continue;
    }
    const role: TranscriptRole = STATUS_LINE.test(line.trim()) ? "status" : "agent";
    if (pending !== null && pending.role === role) {
      pending.lines.push(line);
      continue;
    }
    flush();
    pending = { role, lines: [line] };
  }
  flush();
  return messages;
}

const CODEX_ACTIVITY = /^• (?:Working \(|Reconnecting|Ran\b|You ran\b|Called\b|Explored\b|Searched\b|Waited\b|Running\b|Calling\b|Exploring\b|Searching\b|Waiting\b|Updated Plan$|(?:Edited|Added|Deleted) .+ \(\+\d+ -\d+\)$|Queued follow-up inputs|Messages to be submitted after next tool call)/;
const CODEX_CHROME = /^ +(?:[▸▾⌕└↳] |Worked for <?\d|\d+ background terminals? running\b)/;
type CodexTerminalMessage = { role: "user" | "agent" | "terminal"; text: string };

/** Only the pane's recent text, never a thread identity or evidence of delivery. */
export function codexTerminalMessages(text: string): CodexTerminalMessage[] {
  const rows = text.split("\n").map(row => row.trimEnd());
  // The final prompt belongs to the editor, including drafts and the Ultra editor's ».
  let header = -1, editor = -1;
  for (const [index, row] of rows.entries()) {
    if (/^\s*>_ OpenAI Codex\b/.test(row)) header = index;
    if (/^[›»](?: |$)/.test(row)) editor = index;
  }
  if (editor <= header || rows.slice(editor).some(row => /│|Side from main thread|Ask a follow-up question|\^\/ for side/.test(row))) return [];
  const slashMenu = /^[›»] \//.test(rows[editor]!);
  const messages: CodexTerminalMessage[] = [];
  let current: CodexTerminalMessage | undefined;
  for (const row of rows.slice(header + 1, editor)) {
    if (CODEX_ACTIVITY.test(row) || CODEX_CHROME.test(row) || (slashMenu && /^[›»] \/\S+ {2,}\S/.test(row))) {
      current = undefined;
    } else if (/^[›»•] \S/.test(row)) {
      current = { role: row.startsWith("•") ? "agent" : "user", text: row.slice(2) };
      messages.push(current);
    } else if (current && (!row || row.startsWith("  "))) {
      current.text += "\n" + row.slice(2);
    } else {
      current = undefined;
    }
  }
  for (const message of messages) message.text = message.text.trimEnd();
  // Codex can pin one prompt row above the unmarked tail of a streaming reply.
  const first = messages[0];
  if (messages.length === 1 && first?.role === "user" && rows[0]?.startsWith("› ")
    && rows[1]?.startsWith("  ") && rows[2]?.startsWith("  ") && rows.slice(editor + 1).some(row => row.includes("esc to interrupt"))) {
    const [prompt, ...tail] = first.text.split("\n");
    first.text = prompt!;
    if (tail.length) messages.push({ role: "terminal", text: tail.join("\n") });
  }
  return messages;
}
