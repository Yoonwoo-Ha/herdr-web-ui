import { displayWidth } from "../../../../packages/protocol/secret-prompt.ts";
import type { ScreenRows } from "./terminalScreen.ts";

export interface AgentRecap {
  summary: string;
  next?: string;
}

const CODEX_RECAP = "  ↳ Recap: ";
const CODEX_CONTINUATION = "           ";
const CODEX_PROMPT = /^[›»](?: |$)/;
const COMPOSER_RULE = /^─+$/;
const FOOTER_HINT = /\besc (?:back|cancel|close|exit|dismiss)\b|\benter (?:select|submit|save|continue|open|resume)\b/i;

type ReadRow = () => string | undefined;

const recapReaders = {
  codex: codexRecap,
  claude: (read: ReadRow) => ruledRecap(read, "claude"),
  qwen: (read: ReadRow) => ruledRecap(read, "qwen"),
  muse: (read: ReadRow) => ruledRecap(read, "muse"),
  omp: ompRecap,
  grok: grokRecap,
};

export type RecapAgent = keyof typeof recapReaders;

export function supportsAgentRecap(agent: string | null): agent is RecapAgent {
  return agent !== null && Object.hasOwn(recapReaders, agent);
}

export function parseAgentRecap(agent: string | null, screen: Pick<ScreenRows, "baseY" | "getLine" | "length" | "viewportY">, rows: number): AgentRecap | null {
  const top = screen.baseY;
  if (!supportsAgentRecap(agent) || screen.viewportY !== top) return null;
  let row = Math.min(top + rows, screen.length) - 1;
  return recapReaders[agent](() => {
    if (row < top) return undefined;
    const line = screen.getLine(row--);
    const text = line?.translateToString(true).trimEnd();
    if (agent === "muse" && text?.startsWith("◆ Recap: ") && line?.getCell(0)?.isBold()) return undefined;
    return text;
  });
}

function codexRecap(read: ReadRow): AgentRecap | null {
  let text = readNonblank(read);

  // The status can have a wrapped model line, shortcuts, and warnings.
  let statusRows = 0;
  while (text && !COMPOSER_RULE.test(text)) {
    if (++statusRows > 4 || /^\s*[›»↳•↑↓]/.test(text) || FOOTER_HINT.test(text)) return null;
    const previous = read();
    if ((previous === "" || COMPOSER_RULE.test(previous ?? "")) && !text.startsWith("  ")) return null;
    text = previous;
  }
  if (statusRows === 0 || text === undefined) return null;
  while (text === "") { text = read(); }

  const bottomRule = text && COMPOSER_RULE.test(text) ? text : undefined;
  if (bottomRule) { text = read(); }
  if (text === undefined || !CODEX_PROMPT.test(text) || /^[›»] +(?:\d+\.|\[[ x]\])/.test(text)) return null;
  text = read();
  if (text !== (bottomRule ?? "")) return null;
  text = read();
  while (text === "") { text = read(); }

  const wraps: string[] = [];
  while (text?.startsWith(CODEX_CONTINUATION)) {
    const part = text.slice(CODEX_CONTINUATION.length);
    if (!/^\S/.test(part)) return null;
    wraps.push(part);
    text = read();
  }
  if (!text?.startsWith(CODEX_RECAP)) return null;
  const first = text.slice(CODEX_RECAP.length);
  if (!/^\S/.test(first)) return null;
  if (read()?.startsWith(CODEX_RECAP)) return null;

  const summary = [first];
  let next: string[] | undefined;
  for (const part of wraps.reverse()) {
    if (part === "Next:" || part.startsWith("Next: ")) {
      if (next || part === "Next:") return null;
      next = [part.slice("Next: ".length)];
    } else {
      (next ?? summary).push(part);
    }
  }
  return next ? { summary: summary.join(" "), next: next.join(" ") } : { summary: summary.join(" ") };
}

const AWAY_RECAP = /^※\uFE0E? recap: (\S.*)$/u;
const INDENTED_QWEN_RECAP = /^  ※\uFE0E? recap: (\S.*)$/u;
const QWEN_RULE = /^  ─+(?: [^─]+ ─+)?$/u;
const MUSE_RECAP = /^◆ Recap: (\S.*)$/u;
const CLAUDE_COMMAND_RECAP = /^  ⎿[ \u00A0]+(\S.*)$/u;
const CLAUDE_RECAP_ERROR = /^(?:Nothing to recap yet\b|(?:API )?Error:|(?:Failed to|Could not|Couldn't) generate (?:a )?recap\b)/i;
const CLAUDE_EFFORT = /^ +[◐◑◒◓◔◕●◯] +\S+ · \/effort$/u;

function readNonblank(read: ReadRow): string | undefined {
  let text = read();
  while (text === "") text = read();
  return text;
}

function readSummary(read: ReadRow, text: string | undefined, label: RegExp, continuation: RegExp): string | null {
  const lines: string[] = [];
  while (text) {
    const first = label.exec(text)?.[1];
    if (first !== undefined) return [first, ...lines.reverse()].join(" ");
    const part = continuation.exec(text)?.[1];
    if (part === undefined) return null;
    lines.push(part);
    text = read();
  }
  return null;
}

function ruledRecap(read: ReadRow, agent: "claude" | "qwen" | "muse"): AgentRecap | null {
  let text = readNonblank(read);
  const status: string[] = [];
  while (text && !COMPOSER_RULE.test(text) && !(agent === "qwen" && QWEN_RULE.test(text))) {
    if (status.length === 4 || !/^ {2,}\S/.test(text) || FOOTER_HINT.test(text) || /esc to (?:interrupt|cancel)/i.test(text)) return null;
    status.push(text);
    text = read();
  }
  if (!text || !status.length) return null;
  if (agent === "qwen" && !status.at(-1)?.startsWith("  ➜ ")) return null;
  if (agent === "muse" && (status.length !== 1 || !status[0]?.includes(" · "))) return null;

  const indented = agent === "qwen" && text.startsWith("  ");
  let prompt = read();
  const continuation = indented ? "    " : "  ";
  while (prompt?.startsWith(continuation)) prompt = read();
  const promptMark = agent === "qwen" ? (indented ? /^  >(?:\s|$)/ : /^>(?:\s|$)/) : /^❯(?:\s|$)/;
  if (!prompt || !promptMark.test(prompt) || /^ *[❯>]\s+(?:[/[↑↓]|\d+\.)/.test(prompt)) return null;
  const top = read();
  if (!top) return null;
  if (indented) {
    if (!/^  ─+$/.test(top) || top.length !== displayWidth(text) || /Ctrl\+Q to queue|Enter to steer|esc to disable/i.test(text)) return null;
  } else if (top !== text) return null;

  const readAbove = indented ? () => {
    const line = read();
    return line?.endsWith("█") && displayWidth(line) === top.length + 2 ? line.slice(0, -1).trimEnd() : line;
  } : read;
  text = readAbove();
  let separated = text === "";
  if (separated) text = readNonblank(readAbove);
  if (agent === "claude" && text && CLAUDE_EFFORT.test(text)) {
    text = readNonblank(read);
    separated = true;
  }
  // The explicit /recap command prints a normal command result, so require its command row.
  if (agent === "claude" && (text?.startsWith("     ") || text?.startsWith("  ⎿"))) {
    const summary = readSummary(read, text, CLAUDE_COMMAND_RECAP, /^ {5}(\S.*)$/);
    if (summary === null || read() !== "❯ /recap" || CLAUDE_RECAP_ERROR.test(summary)) return null;
    return { summary };
  }
  if (!separated) return null;
  const summary = agent === "muse"
    ? readSummary(read, text, MUSE_RECAP, /^ {9}(\S.*)$/)
    : indented
      ? readSummary(readAbove, text, INDENTED_QWEN_RECAP, /^ {4,}(\S.*)$/)
      : readSummary(read, text, AWAY_RECAP, /^ {2}(\S.*)$/);
  return summary === null ? null : { summary };
}

function ompRecap(read: ReadRow): AgentRecap | null {
  let text = readNonblank(read);
  while (text && /^ {3}\S/.test(text)) text = read();
  if (!text || !/^╰─(?: |$)/.test(text) || /^╰─ +\//.test(text)) return null;
  const header = read();
  const legacy = text.endsWith("╯");
  if (!header || !(legacy ? /^╭─+ π > .*─╮$/ : /^ π > .*─$/).test(header) || read() !== "") return null;
  text = readNonblank(read);
  const summary = text?.startsWith(" ")
    ? readSummary(read, text, /^ ※ recap: (\S.*)$/u, /^ (\S.*)$/)
    : /^※ recap: (\S.*)$/u.exec(text ?? "")?.[1] ?? null;
  return summary === null ? null : { summary };
}

function grokRecap(read: ReadRow): AgentRecap | null {
  const status = readNonblank(read);
  if (!status || !/^  Shift\+Tab:mode +│ +Ctrl\+[.x]:shortcuts$/.test(status)) return null;
  const bottom = readNonblank(read);
  if (!bottom || !/^  ╰─+ .* ─╯$/.test(bottom)) return null;

  let text = read();
  while (text && /^  │ {3}[^│└┘┌┐]*│$/.test(text)) text = read();
  if (!text || !/^  │ ❯(?: +[^│└┘┌┐]*)?│$/.test(text) || /^  │ ❯ +\//.test(text)) return null;
  if (!/^  ╭─+╮$/.test(read() ?? "") || read() !== "") return null;

  text = readNonblank(read);
  const lines: string[] = [];
  while (text?.startsWith("  ┃  ")) {
    lines.push(text.slice("  ┃  ".length));
    text = read();
  }
  if (lines.length === 0 || text !== "  ┃" || read() !== "  ┃  ◆ Recap") return null;
  return { summary: lines.reverse().join(" ") };
}
