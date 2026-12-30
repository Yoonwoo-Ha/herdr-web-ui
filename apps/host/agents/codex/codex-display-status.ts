import { closeSync, fstatSync, readSync } from "node:fs";
import { join } from "node:path";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { openBound } from "../common/conversation-shared.ts";
import type { Columns } from "./codex-display-screen.ts";
import { CODEX_TURN_FOOTER, completedRowsMatch } from "./codex-screen-match.ts";
import { lastLine, MODEL_ROW } from "./codex-steering.ts";
import { record, UUID } from "./codex-transcript-parser.ts";
import { codexOwnScreenOpen } from "../../dialogs/codex.ts";
import { SOLID_RULE_RE } from "../../dialogs/shared.ts";

/** `main` is null for a side chat that has the whole screen: the thread it was opened from is its rollout's to say. */
export type CodexStatus = { focus: "single"; main: string } | { focus: "main" | "side"; main: string; side: string } | { focus: "side"; main: null; side: string };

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
export const SHORTCUTS = new RegExp(
  /^← for agents(?: · (?:\? for shortcuts|esc to interrupt))?(?: · (?:\^|ctrl\+)\/ for side)?/.source +
  `(?:\\s+⚠ .*|\\s{2,}(?:${GOAL_STATE})(?: · ${GOAL_WARNING})?)?$`,
);
const TOKEN = /^ov#[0-9a-f]{20}$/;
const POSSIBLE = /ov#|[0-9a-f]{8}-[0-9a-f]{4}-/i;
const WARNING = /^ {3,}⚠ (?:1 warning|(?:[2-9]|[1-9]\d+) warnings) · f2 to view$/;

/** Codex ends a status line that needs more rows than it has with "…", at times inside the thread ID. The first two
 * groups of an ID are only the time it was made, so a usable start reaches through the third, which adds random bits. */
const CUT_ID_LENGTH = 18;
export function cutThreadId(item: string): string | null {
  const start = /^(.*?) ?…$/.exec(item)?.[1]?.toLowerCase();
  return start !== undefined && start.length >= CUT_ID_LENGTH && UUID.test(start + "00000000-0000-0000-0000-000000000000".slice(start.length))
    ? start : null;
}

/** Codex reserves the last column. A new row must continue an ID or carry
 * status items, and its first word must not have fit on the preceding row. */
function draftWraps(rows: string[], cols?: number): boolean {
  if (rows.length === 1) return true;
  if (!cols || rows.some(row => Bun.stringWidth(row) >= cols)) return false;
  const continuation = rows.slice(1);
  if (codexOwnScreenOpen(continuation.join("\n"))) return false;
  return continuation.every((row, index) => {
    const previous = rows[index]!;
    const text = row.trim();
    if (/^(?:←|⚠|\?|Press |esc )/.test(text)) return false;
    if (!text.includes("·") && !(previous.endsWith("-") && /^[0-9a-f-]+$/i.test(text))) return false;
    return Bun.stringWidth(previous) + Bun.stringWidth(text.split(" ", 1)[0]!) >= cols - 1;
  });
}

/** Codex hides the shortcuts while typing. Without them, require a model
 * row with the ID immediately after the effort. A quoted ID alone is ambiguous. */
function statusItem(screen: string, shortcuts: boolean, split: boolean, cols?: number): string | null | undefined {
  const rows = screen.trimEnd().split("\n").slice(-8).map(row => row.trimEnd());
  const composer = lastLine(rows, row => /^[›»]/.test(row));
  if (composer < 0) return undefined;
  const tail = rows.slice(composer + 1);
  if (!POSSIBLE.test(tail.join("").replaceAll(" ", ""))) return undefined;
  const editor = rows[composer]!;
  const draft = !/^[›»] Ask Codex to do anything$/.test(editor) && !(split && /^[›»]$/.test(editor));
  // a side chat open behind the main one is named by the hints alone (`^/ for side`), which are read below
  if (!split && rows.slice(composer).some((row, at, under) => /│|Side from main thread|Ask a follow-up question/.test(row)
    || at < under.length - 1 && /\/ for side/.test(row))) return null;
  const separator = tail.shift();
  if (separator !== "" && (!separator || !SOLID_RULE_RE.test(separator) || rows[composer - 1] !== separator)) return null;
  if (draft) {
    if (WARNING.test(tail.at(-1) ?? "")) tail.pop();
    if (split || !/^[›»] +\S/.test(editor) || rows[composer - 1] !== separator || !draftWraps(tail, cols)) return null;
  } else if (shortcuts) {
    const hint = tail.pop();
    // When scrolled back, Codex replaces the shortcuts below the same live status line.
    const history = hint === "  New activity · Earlier messages available.  enter/esc latest · ? shortcuts";
    if (!SHORTCUTS.test(hint?.trim() ?? "") && (split || (!history && hint !== "  ? / esc close"))) return null;
  }
  if (!tail.length || tail.length > 4 || tail.some(row => !/^  \S/.test(row))) return null;
  const items = tail.map(row => row.trim()).join("").split("·").map(item => item.trim());
  const possible = items.filter(item => POSSIBLE.test(item));
  if (possible.length !== 1) return null;
  const item = possible[0]!;
  if (draft && (!MODEL_ROW.test(items[0] + " ·") || items[1] !== item || !UUID.test(item))) return null;
  if (item === items.at(-1) && cutThreadId(item)) return item;
  return UUID.test(item) ? item.toLowerCase() : TOKEN.test(item) ? item : null;
}

/** The thread that Codex's own rows name below its input box, whatever stands in that box or in the place of their hints: enough to
 * show the conversation, not to find a target. They are the last rows without a gap. A draft may name a thread too, and ends above one. */
export function codexFooterStatus(screen: string): CodexStatus | undefined {
  const rows = screen.trimEnd().split("\n").map(row => row.trimEnd());
  const gap = lastLine(rows, row => row === "" || SOLID_RULE_RE.test(row));
  const editor = lastLine(rows, row => /^[›»!](?: |$)/.test(row));
  if (editor < 0 || gap < editor) return undefined;
  // an ID wraps behind one of its hyphens, and a hint may follow it on a row of its own
  const text = rows.slice(gap + 1).reduce((all, row) => all + (all.endsWith("-") ? "" : " ") + row.trim(), "");
  const ids = new Set(text.split("·").map(item => item.trim().split(" ", 1)[0]!.toLowerCase()).filter(word => UUID.test(word) || TOKEN.test(word) || cutThreadId(word)));
  return ids.size === 1 ? { focus: "single", main: [...ids][0]! } : undefined;
}

/** Undefined leaves ordinary screen matching available. A contradictory status must veto it. */
export function codexDisplayStatus(screen: string, columns: Columns | null, cols?: number): CodexStatus | null | undefined {
  if (columns?.main === null) {
    const side = statusItem(columns.side, false, true);
    return side == null ? side : { focus: "side", main: null, side };
  }
  const main = statusItem(columns?.main ?? screen, columns?.focus !== "side", !!columns, cols);
  if (!columns) return main == null ? main : { focus: "single", main };
  const side = statusItem(columns.side, false, true);
  if (main === undefined && side === undefined) return undefined;
  if (!main || !side || main === side || TOKEN.test(main) !== TOKEN.test(side)) return null;
  return { focus: columns.focus, main, side };
}

/** Null, or an error, when the file is there but tells nothing: it may name another provider. */
function statusSettings(home: string) {
  let fd: number;
  try { fd = openBound(join(home, "config.toml")); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 256 * 1024) return null;
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) !== bytes.length) return null;
    return record(record(Bun.TOML.parse(bytes.toString("utf8"))).tui);
  } finally { closeSync(fd); }
}

/** The same text could be a thread name or project. Require the user to have chosen an ID. */
export function statusConfigured(home: string, args: readonly string[], status?: CodexStatus): boolean {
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
  const file = statusSettings(home);
  if (!file) return false;
  // Codex merges its overrides key by key: the file's provider still writes the line
  const tui = override === undefined ? file : { ...file, status_line: override };
  const marker = record(tui.status_line_provider).tool === "ovis_statusline";
  if (status ? TOKEN.test(status.main === null ? status.side : status.main) : marker) return marker;
  // Codex 0.171 added the setting; /statusline saves its own line as "default" and an MCP server's as a table.
  const builtin = tui.status_line_provider === undefined || tui.status_line_provider === "default";
  return builtin && Array.isArray(tui.status_line) && tui.status_line.includes("thread-id");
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
