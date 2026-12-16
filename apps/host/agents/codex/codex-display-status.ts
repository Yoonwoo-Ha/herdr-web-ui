import { closeSync, fstatSync, readSync } from "node:fs";
import { join } from "node:path";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { openBound } from "../common/conversation-shared.ts";
import type { codexColumns } from "./codex-display-screen.ts";
import { CODEX_TURN_FOOTER, completedRowsMatch } from "./codex-screen-match.ts";
import { lastLine } from "./codex-steering.ts";
import { record, UUID } from "./codex-transcript-parser.ts";
import { SOLID_RULE_RE } from "../../dialogs/shared.ts";

export type CodexStatus = { focus: "single"; main: string } | { focus: "main" | "side"; main: string; side: string };

/** Codex right-aligns the /goal state and any warnings beside the shortcuts. */
const GOAL_TIME = /(?:\d+[sm]|\d+h(?: \d+m)?|\d+d \d+h \d+m)/.source;
const TOKEN_COUNT = /\d+(?:\.\d{1,2})?[KMBT]?/.source;
const GOAL_STATE = [
  `Pursuing goal(?: \\((?:${GOAL_TIME}|${TOKEN_COUNT} / ${TOKEN_COUNT})\\))?`,
  `Goal achieved(?: \\((?:${GOAL_TIME}|${TOKEN_COUNT} tokens)\\))?`,
  `Goal unmet \\(${TOKEN_COUNT} / ${TOKEN_COUNT} tokens\\)`,
  /Goal (?:paused|stalled|hit usage limits) \(\/goal resume\)/.source,
  "Goal abandoned",
  /∞ Persistent(?: \((?:\d+h )?(?:\d+m )?\d+s\))?|∞ Sleeping/.source,
].join("|");
const GOAL_WARNING = /⚠ (?:1 warning|(?:[2-9]|[1-9]\d+) warnings) · f2 to view/.source;
const SHORTCUTS = new RegExp(
  /^← for agents(?: · (?:\? for shortcuts|esc to interrupt))?(?: · \^\/ for side)?/.source +
  `(?:\\s+⚠ .*|\\s{2,}(?:${GOAL_STATE})(?: · ${GOAL_WARNING})?)?$`,
);
const TOKEN = /^ov#[0-9a-f]{20}$/;
const POSSIBLE = /ov#|[0-9a-f]{8}-[0-9a-f]{4}-/i;

/** Only the rows between the empty editor and its shortcuts can carry status items.
 * Codex wraps even a UUID at narrow widths. A bare ID in a message is never an item. */
function statusItem(screen: string, shortcuts: boolean, split: boolean): string | null | undefined {
  const rows = screen.trimEnd().split("\n").slice(-8).map(row => row.trimEnd());
  const composer = lastLine(rows, row => /^[›»]/.test(row));
  if (composer < 0) return undefined;
  const tail = rows.slice(composer + 1);
  if (!POSSIBLE.test(tail.join("").replaceAll(" ", ""))) return undefined;
  if (!/^[›»] Ask Codex to do anything$/.test(rows[composer]!) && !(split && /^[›»]$/.test(rows[composer]!))) return null;
  if (!split && tail.some(row => /│|Side from main thread|Ask a follow-up question|\^\/ for side/.test(row))) return null;
  const separator = tail.shift();
  if (separator !== "" && (!separator || !SOLID_RULE_RE.test(separator) || rows[composer - 1] !== separator)) return null;
  if (shortcuts && !SHORTCUTS.test(tail.pop()?.trim() ?? "")) return null;
  if (!tail.length || tail.length > 4 || tail.some(row => !/^  \S/.test(row))) return null;
  const items = tail.map(row => row.trim()).join("").split("·").map(item => item.trim());
  const possible = items.filter(item => POSSIBLE.test(item));
  if (possible.length !== 1) return null;
  const item = possible[0]!;
  return UUID.test(item) ? item.toLowerCase() : TOKEN.test(item) ? item : null;
}

/** Undefined leaves ordinary screen matching available. A contradictory status must veto it. */
export function codexDisplayStatus(screen: string, columns: ReturnType<typeof codexColumns>): CodexStatus | null | undefined {
  const main = statusItem(columns?.main ?? screen, columns?.focus !== "side", !!columns);
  if (!columns) return main == null ? main : { focus: "single", main };
  const side = statusItem(columns.side, false, true);
  if (main === undefined && side === undefined) return undefined;
  if (!main || !side || main === side || TOKEN.test(main) !== TOKEN.test(side)) return null;
  return { focus: columns.focus, main, side };
}

function statusSettings(home: string) {
  const fd = openBound(join(home, "config.toml"));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) !== bytes.length) return null;
    return record(record(Bun.TOML.parse(bytes.toString("utf8"))).tui);
  } finally { closeSync(fd); }
}

/** The same text could be a thread name or project. Require the user to have chosen an ID. */
export function statusConfigured(home: string, args: readonly string[], status: CodexStatus): boolean {
  let override: unknown;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    const option = arg === "-c" || arg === "--config" ? args[++i] : /^(?:-c=?|--config=)(.*)$/s.exec(arg)?.[1];
    if (!option || !/^\s*tui\b/.test(option)) continue;
    const key = /^\s*tui\.([\w-]+)\s*[.=]/.exec(option)?.[1];
    if (key && key !== "status_line" && key !== "status_line_provider") continue;
    if (!/^\s*tui\.status_line\s*=/.test(option) || override !== undefined) return false;
    override = record(record(Bun.TOML.parse(option)).tui).status_line;
  }
  const tui = override === undefined ? statusSettings(home) : { status_line: override };
  if (!tui) return false;
  if (TOKEN.test(status.main)) return record(tui.status_line_provider).tool === "ovis_statusline";
  return !tui.status_line_provider && Array.isArray(tui.status_line) && tui.status_line.includes("thread-id");
}

/** Only a complete, plain question and answer can contradict a settled page by text.
 * Rich rendering, clipped output and running turns need the status evidence alone. */
export function statusContradicts(screen: string, turns: ConversationTurn[]): boolean {
  const rows = screen.split("\n").map(line => line.trimEnd()).filter(Boolean);
  const input = lastLine(rows, row => /^[›»]/.test(row));
  const [question, answer, time] = rows.slice(Math.max(0, input - 3), input);
  if (!question?.startsWith("› ") || !answer?.startsWith("• ") || !time || !CODEX_TURN_FOOTER.test(time)) return false;
  const user = turns.at(-2), assistant = turns.at(-1);
  if (user?.role !== "user" || assistant?.role !== "assistant") return false;
  const differs = (turn: ConversationTurn, row: string) => {
    const part = turn.parts[0];
    return turn.parts.length === 1 && part?.kind === "text" && /^[\p{L}\p{N} ,.!?]+$/u.test(part.text)
      && !completedRowsMatch(part.text, row.slice(2));
  };
  return differs(user, question) || differs(assistant, answer);
}
