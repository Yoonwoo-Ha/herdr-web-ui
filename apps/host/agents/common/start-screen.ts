import { screenFromAnsi, type ScreenCell } from "../../../../packages/protocol/input-row.ts";
import type { ConversationMetadata, ConversationResponse } from "../../../../packages/protocol/protocol.ts";

/**
 * Models stated by the agent's own layout before its transcript exists.
 * omp is deliberately excluded: its display names require a catalog lookup, and listing
 * that catalog can refresh the CLI's OAuth credentials.
 */
type Screen = Pick<ConversationMetadata, "model" | "reasoning_effort">;
const NOTHING: Screen = { model: null, reasoning_effort: null };

/** Claude's model families and a version part, as its ids and display names write them (also conversation-metadata.ts) */
export const CLAUDE_FAMILY = "opus|sonnet|haiku|fable|mythos";
export const VERSION = "[1-9]\\d?";
const EFFORT = "none|minimal|low|medium|high|xhigh|max";

function lastMatch(lines: string[], pattern: RegExp): RegExpExecArray | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = pattern.exec(lines[index]!);
    if (match) return match;
  }
  return null;
}

/**
 * `▝▜██████▀  Haiku 5.5 · Claude Max`, the line under `Claude Code v…`. It names the effort only where one was picked
 * (`Opus 5.6 with high effort · Claude Max`), and Claude redraws it as `/model` and `/effort` change either (2.1.354).
 */
function claudeScreen(lines: string[]): Screen {
  const title = lastMatch(lines, /Claude Code v\d/u);
  if (!title) return NOTHING;
  const named = new RegExp(`(?:^|\\s)(${CLAUDE_FAMILY}) (${VERSION})(?:\\.(0|${VERSION}))?(?: with (${EFFORT}) effort)? · `, "iu").exec(lines[lines.lastIndexOf(title.input) + 1] ?? "");
  if (!named) return NOTHING;
  return { model: `claude-${named[1]!.toLowerCase()}-${named[2]}${named[3] === undefined ? "" : `-${named[3]}`}`, reasoning_effort: named[4] ?? null };
}

/** A prompt line of Codex's: one sent (`›`), or its composer, which it marks `»` at Ultra reasoning effort (0.164 on, its `prompt_glyph`). */
const CODEX_PROMPT = /^\s*[›»](?:\s|$)/u;

/** The banner's own line, boxed or not, a session header's and a /status card's first: an answer that only mentions it is none. */
const CODEX_BANNER = /^[\s\u2502|]*>_ OpenAI Codex \(v\d[^)]*\)[\s\u2502|]*$/u;

/** The lines under the last Codex session header down to its composer footer, the model and
 * effort that footer states, or null when the screen does not show both. */
function codexLayout(lines: string[]): { header: number; visible: string[]; end: number; model: RegExpExecArray } | null {
  let header = lines.length - 1;
  while (header >= 0 && !CODEX_BANNER.test(lines[header]!)) header--;
  if (header < 0) return null;
  const visible = lines.slice(header + 1);
  // one word: OpenAI's `GPT-6-Luna`, or the name a custom model provider gives it (`gpt-6.1-terra`, `DeepSeek4.1flash(OpenCode)`, #3263)
  const footer = new RegExp(`^\\s*([^\\s·]+) (${EFFORT}|ultra)(?: \\w+)? · `, "u");
  let end = visible.length - 1;
  while (end >= 0 && visible[end]!.trim() === "") end--;
  if (end < 1 || !/^\s*[←?].*(?:for agents|shortcuts)/u.test(visible[end]!)) return null;
  const model = footer.exec(visible[end - 1]!);
  if (!model || !visible.slice(0, end - 1).some((line) => CODEX_PROMPT.test(line))) return null;
  return { header, visible, end, model };
}

/** Only the live composer footer owns a Codex model. Text above it (an answer quoting the
 * /model picker, a draft) never does, and while a popup hides the footer the model is unknown.
 * OpenAI's `GPT-…` is given as its id; a model another provider names is kept as written. */
function codexScreen(lines: string[]): Screen {
  const found = codexLayout(lines)?.model;
  if (!found) return NOTHING;
  return { model: /^GPT-/u.test(found[1]!) ? found[1]!.toLowerCase() : found[1]!, reasoning_effort: found[2]! };
}

/** A cell Codex draws for something said or done: an answer or a tool call, a warning, an error. */
const CODEX_CELL = /^\s*[•⚠■]/u;

// Codex's own usage notices, as its TUI words them (codex-rs/tui rate_limits.rs and usage_notice.rs), with every space
// taken out: Codex wraps them at the pane's width, the terminal may wrap them again mid-word, and only a whole notice counts.
// The limit is named by its window, a reset is told in the pane's 12- or 24-hour clock with its day unless it is today, and
// the line above the composer shortens to fit (`⚠ weekly 14% left`).
const CODEX_LIMIT = "(?:5h|daily|weekly|monthly|annual|usage|secondaryusage)";
const CODEX_LIMIT_LEFT = "(?:<1|100|\\d{1,2})%";
const CODEX_RESET = "·resetsat(?:(?:1[0-2]|[1-9]):[0-5]\\d[AP]M|(?:[01]\\d|2[0-3]):[0-5]\\d)(?:on\\d{1,2}[A-Z][a-z]{2})?";
const CODEX_LIMIT_NOTICE = new RegExp(`^⚠(?:${CODEX_LIMIT}|monthlyspend)(?:limit:(?:only)?${CODEX_LIMIT_LEFT}left(?:${CODEX_RESET})?(?:·/status)?|${CODEX_LIMIT_LEFT}left)$`, "u");
const CODEX_LIMIT_HEADS_UP = new RegExp(`^⚠Headsup,youhavelessthan(?:100|\\d{1,2})%ofyour${CODEX_LIMIT}limitleft\\.(?:Run/statusforabreakdown\\.)?$`, "u");

/** Which of Codex's usage notices `rows` are, the whole of it (the line above the composer, or the warning a usage read adds), or null. */
export function codexUsageNotice(rows: readonly string[]): "limit" | "heads-up" | null {
  const joined = rows.join("").replace(/\s/gu, "");
  return CODEX_LIMIT_NOTICE.test(joined) ? "limit" : CODEX_LIMIT_HEADS_UP.test(joined) ? "heads-up" : null;
}

/**
 * Whether `lines` hold a cell Codex drew for something said or done. Its usage notices are no such cell: each is a whole
 * cell, its first line and the lines it wraps onto (up to a blank line, another cell or a prompt), that is a notice
 * whole (codexUsageNotice). Any other warning still is one.
 */
function codexCellAmong(lines: readonly string[]): boolean {
  for (let at = 0; at < lines.length; at++) {
    if (!CODEX_CELL.test(lines[at]!)) continue;
    let end = at;
    while (end + 1 < lines.length && lines[end + 1]!.trim() !== "" && !CODEX_CELL.test(lines[end + 1]!) && !CODEX_PROMPT.test(lines[end + 1]!)) end++;
    if (codexUsageNotice(lines.slice(at, end + 1)) === null) return true;
    at = end;
  }
  return false;
}

/**
 * Whether `lines`, from under a Codex session header down to its footer's model row, hold its composer with nothing said
 * above or below it but Codex's usage notices. The rule Codex draws right above a boxed composer (0.174 on, with no
 * background set) is the composer's own when the first rule below it is the same: a notice may stand on it. Any other rule
 * stays a line of the notice above it, and so no notice.
 */
function codexNothingSaid(lines: readonly string[]): boolean {
  const composer = lines.findIndex((line) => CODEX_PROMPT.test(line));
  if (composer < 0) return false;
  const top = lines[composer - 1]?.trimEnd();
  const boxed = top !== undefined && /^─+$/u.test(top) && lines.slice(composer + 1).find((line) => /^─+$/u.test(line.trimEnd()))?.trimEnd() === top;
  return !codexCellAmong(lines.slice(0, boxed ? composer - 1 : composer))
    && !lines.slice(composer + 1).some((line) => CODEX_PROMPT.test(line) || CODEX_CELL.test(line));
}

/** The rows of the card /status draws (codex-rs/tui status snapshots), boxed or not: its usage link, its token and context counts. */
const CODEX_STATUS_CARD_ROW = /^[\s\u2502|]*(?:Visit https:\/\/chatgpt\.com\/|Token usage:\s|Context window:\s)/u;

/**
 * The session header the last Codex header (`last`) stands for, as an index of `lines`: itself, or where that is the banner
 * of a /status card, the nearest banner above it that is no card. Null when only cards are on screen: the session they
 * were drawn in scrolled away above it, and what was said there with it. A card's rows run down to the next banner, the
 * last card's to the composer (`composer`).
 */
function codexSessionHeader(lines: readonly string[], last: number, composer: number): number | null {
  let below = composer;
  for (let at = last; at >= 0; at--) {
    if (!CODEX_BANNER.test(lines[at]!)) continue;
    if (!lines.slice(at + 1, below).some((line) => CODEX_STATUS_CARD_ROW.test(line))) return at;
    below = at;
  }
  return null;
}

/**
 * Whether a Codex screen is its start screen with nothing said in it yet: under the last session
 * header, its card and start tips, then the composer (the first prompt line, `›`) with what it
 * holds, then the footer. A message sent or a resumed conversation puts a prompt or an answer
 * above the composer, and a long one pushes the header off the screen; either way this says no.
 * So does one said above the header, a session started after another one in the same terminal. A
 * /status card begins with the same banner: its session's own header must be on screen above it
 * (codexSessionHeader), and everything under that header counts. Codex's usage notices between the
 * header and the composer (codexUsageNotice) say nothing was said.
 */
export function codexStartScreenUnused(screen: string): boolean {
  const all = screen.split("\n");
  const session = codexSession(all);
  return session !== null && !all.slice(0, session.header).some((line) => CODEX_PROMPT.test(line) || CODEX_CELL.test(line))
    && codexNothingSaid(session.lines);
}

/** The last Codex session on screen: its header (codexSessionHeader) and the lines under it down to its footer's model row, or null. */
function codexSession(all: string[]): { header: number; lines: string[] } | null {
  const layout = codexLayout(all);
  if (layout === null) return null;
  // codexLayout found the composer above the model row: the first prompt line under the last header
  const composer = layout.header + 1 + layout.visible.findIndex((line) => CODEX_PROMPT.test(line));
  const header = codexSessionHeader(all, layout.header, composer);
  return header === null ? null : { header, lines: all.slice(header + 1, layout.header + layout.end) };
}

const AGY_HEADER = /^(?:\s*[▄▀]+)*\s*Antigravity CLI \d[\d.]*\s*$/u;
const AGY_RULE = /^\s*─{10,}\s*$/u;
const AGY_PROMPT = /^\s*>(?:\s|$)/u;
const AGY_CELL = /^\s*[✦●•■](?:\s|$)/u;
const AGY_ACTIVE_HINT = /^\s*(?:esc to cancel|press (?:up|↑) to edit queued messages)\b/iu;

/** Agy's row for a turn the person stopped, whitespace aside: a narrow pane wraps it over rows, at a space or not. */
const AGY_STOP_ROW = "⎿Interrupted·WhatshouldAntigravityCLIdoinstead?";

/**
 * Whether Agy's own status row, the last one on its screen, reads it at rest (`? for shortcuts`) or at work
 * (`esc to cancel`); null for any other last row (a dialog's keys, a scrolled or cleared screen). Agy reports working
 * to herdr-core while a background task it started runs, though it is back at its prompt; herdr's own rules read that
 * prompt as at rest ("Once the agent is back at its prompt they do not count as working").
 */
export function agyStatusRowAtRest(screen: string): boolean | null {
  const last = screen.split("\n").map((line) => line.trim()).filter((line) => line !== "").at(-1);
  if (last === undefined) return null;
  if (last.startsWith("? for shortcuts")) return true;
  if (last.startsWith("esc to cancel")) return false;
  return null;
}

/**
 * Whether Agy shows a turn the person stopped, at rest. From the bottom: the composer's status row at rest
 * (`? for shortcuts`), its box (a rule, the prompt `>` and anything typed in it, a rule), and right above the box
 * Agy's own stop row, `⎿  Interrupted · What should Antigravity CLI do instead?`, whole, or wrapped over the rows a
 * narrow pane gives it. Stopped before any reply, or after a tool ran, Agy (1.5.24 to 1.5.30) writes no stop to its
 * ledger or its database, so the screen alone tells the turn is over. Another row (a tool's `⎿  Interrupted system
 * call`), a prompt sent after the stop (it draws below the row), or a screen whose bottom is no composer, is none.
 * A custom `statusLine` stacked under Agy's own status row (`stack_with_default: true`) is one row that `customStatusRow`
 * (dialogs/agy.ts isCustomAgyStatusRow) tells, passed over. One drawn in place of Agy's row tells no rest: none.
 */
export function agyInterruptedAtRest(screen: string, customStatusRow: (row: string) => boolean = () => false): boolean {
  const lines = screen.split("\n");
  let at = lines.length - 1;
  const blanks = () => { while (at >= 0 && lines[at]!.trim() === "") at--; };
  blanks();
  // A newer active or queued footer can be drawn below an older resting row.
  if (at >= 0 && !AGY_ACTIVE_HINT.test(lines[at]!) && !/^\s*\? for shortcuts(?:\s|$)/u.test(lines[at]!) && customStatusRow(lines[at]!)) { at--; blanks(); }
  if (at < 0 || !/^\s*\? for shortcuts(?:\s|$)/u.test(lines[at]!)) return false;
  at--;
  blanks();
  if (at < 0 || !AGY_RULE.test(lines[at]!)) return false;
  at--;
  let prompt: string | null = null;
  for (; at >= 0 && !AGY_RULE.test(lines[at]!); at--) if (lines[at]!.trim() !== "") prompt = lines[at]!;
  if (at < 0 || prompt === null || !AGY_PROMPT.test(prompt)) return false;
  at--;
  blanks();
  // its rows from the last up: the first of them is the one the `⎿` begins
  const row: string[] = [];
  for (; at >= 0 && lines[at]!.trim() !== "" && row.length < 4; at--) {
    row.unshift(lines[at]!.trim());
    if (row[0]!.startsWith("⎿")) break;
  }
  return row[0]?.startsWith("⎿") === true && row.join("").replace(/\s+/gu, "") === AGY_STOP_ROW;
}

/** Agy 1.6 hides its shortcut hint while a draft is present. Only the write that just pasted
 * this draft can use that screen. A wrap can split a word or consume a separating space. */
function agyPastedDraft(rows: string[], pasted: string): boolean {
  if (!pasted.trim() || !rows[0]?.startsWith("> ") || rows[0].length <= 2) return false;
  let at = 0;
  for (const [i, row] of rows.entries()) {
    if (i && row !== "" && !row.startsWith("  ")) return false;
    const part = row.slice(2);
    if (i && pasted[at] === "\n") at++;
    else if (!part) return false;
    else if (i && pasted[at] === " " && !pasted.startsWith(part, at)) at++;
    if (!pasted.startsWith(part, at)) return false;
    at += part.length;
  }
  // A terminal text read drops trailing spaces, including the one closeMention adds.
  return /^ *$/u.test(pasted.slice(at));
}

/** The screen to its last drawn row, less a custom `statusLine` row there. Agy's own row is never taken for a custom one. */
export function withoutAgyStatusLine(screen: string, customStatusRow: (row: string) => boolean): string {
  const lines = screen.split("\n");
  const dropBlanks = () => { while (lines.at(-1)?.trim() === "") lines.pop(); };
  dropBlanks();
  const last = lines.at(-1);
  if (last !== undefined && !/^\s*(?:\? for shortcuts|esc to cancel)(?:\s|$)/u.test(last) && customStatusRow(last)) { lines.pop(); dropBlanks(); }
  return lines.join("\n");
}

const AGY_NEW_HEADER = /Antigravity CLI (?:1\.(?:[6-9]|\d{2,})|[2-9]\d*)\.\d+\s*$/u;

/** The modes Agy's hint names in an empty editor: `Auto mode: edits & safe commands auto-approved (shift+tab to cycle)` */
export const AGY_MODES = "Auto|Accept-edits|Plan|Best-of-N";
const AGY_HINT_START = new RegExp(`^\\s*>\\s+(?:${AGY_MODES}) mode:\\s+\\S`, "u");
/** The whole hint, whitespace aside: a narrow pane wraps it at a space or not. */
const AGY_HINT_WHOLE = new RegExp(`^>(?:${AGY_MODES})mode:[^()]+\\(shift\\+tabtocycle\\)$`, "u");

function agyEmptyStartBox(box: readonly string[]): boolean {
  if (box.length === 1 && box[0]!.trim() === ">") return true;
  return box.length <= 4 && AGY_HINT_START.test(box[0]!) && AGY_HINT_WHOLE.test(box.join("").replace(/\s+/gu, ""));
}

/**
 * Whether Agy has cleared its start screen and not drawn it again yet, as it does for a new width: nothing at all, or only
 * the footer of its input at rest without the box that stands right above it (1.6.2: 7 ms and 166 ms). Its own lists
 * (/model, /help, /config, ?) take that footer away.
 */
export function agyStartScreenCleared(screen: string, customStatusRow: (row: string) => boolean = () => false): boolean {
  const rows = withoutAgyStatusLine(screen, customStatusRow).split("\n").filter((line) => line.trim() !== "");
  return rows.length === 0 || (/^\s*\? for shortcuts(?:\s|$)/u.test(rows.at(-1)!) && !AGY_RULE.test(rows.at(-2) ?? ""));
}

/**
 * Whether an Agy screen is its start screen with nothing said in it yet: under the last session
 * header, its banner and optional startup warning, then the composer (`>` between two full-width
 * rules) and its `? for shortcuts` footer (or a custom `statusLine` command's row, or none when
 * that command prints nothing), with no prompt, command, answer, or panel above or below the
 * composer. Without `? for shortcuts`, only an empty 1.6+ editor (bare `>` or Agy's mode hint) or
 * the paste that just hid the footer counts.
 */
export function agyStartScreenUnused(screen: string, pasted?: string, customStatusRow: (row: string) => boolean = () => false): boolean {
  const all = withoutAgyStatusLine(screen, customStatusRow).split("\n");
  let header = all.length - 1;
  while (header >= 0 && !AGY_HEADER.test(all[header]!)) header--;
  if (header < 0 || all.slice(0, header).some((line) => AGY_RULE.test(line) || AGY_PROMPT.test(line) || AGY_CELL.test(line))) return false;
  const visible = all.slice(header + 1);
  const end = visible.length - 1;
  if (end < 2) return false;
  const last = visible[end]!;
  const footer = /^\s*\? for shortcuts(?:\s|$)/u.test(last);
  const modern = AGY_NEW_HEADER.test(all[header]!);
  const firstPaste = pasted !== undefined && modern;
  // The right-aligned mode, model and effort can remain after the left hint disappears.
  const modelOnly = firstPaste && /^ {2,}\S/u.test(last) && !AGY_ACTIVE_HINT.test(last)
    && !AGY_TASKS_SUFFIX.test(last.replace(AGY_USAGE_SUFFIX, "")) && agyScreen([last]).model !== null;
  let lower = footer || modelOnly ? end - 1 : end;
  while (lower >= 0 && visible[lower]!.trim() === "") lower--;
  if (lower < 2 || !AGY_RULE.test(visible[lower]!)) return false;
  let upper = lower - 1;
  while (upper >= 0 && !AGY_RULE.test(visible[upper]!)) upper--;
  if (upper < 0 || visible.slice(0, upper).some((line) => AGY_RULE.test(line) || AGY_PROMPT.test(line) || AGY_CELL.test(line))) return false;
  if (firstPaste) {
    if (modelOnly && Bun.stringWidth(last) !== Bun.stringWidth(visible[lower]!)) return false;
    return visible[upper] === visible[lower] && agyPastedDraft(visible.slice(upper + 1, lower), pasted);
  }
  const box = visible.slice(upper + 1, lower).filter((line) => line.trim() !== "");
  if (box.length === 0 || !AGY_PROMPT.test(box[0]!) || !box.slice(1).every((line) => /^\s{2,}\S/u.test(line))) return false;
  return footer || (modern && visible[upper] === visible[lower] && agyEmptyStartBox(box));
}

/** OpenCode's logo as its home screen draws it (2.0.32 to 2.2.2): "open" and "code" side by side, or, in a narrow pane, "open" over "code". */
const OPENCODE_OPEN = ["█▀▀█ █▀▀█ █▀▀█ █▀▀▄", "█  █ █  █ █▀▀▀ █  █", "▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀▀▀▀"];
const OPENCODE_CODE = ["█▀▀▀ █▀▀█ █▀▀█ █▀▀█", "█    █  █ █  █ █▀▀▀", "▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀"];
const OPENCODE_LOGO = OPENCODE_OPEN.map((row, index) => `${row} ${OPENCODE_CODE[index]}`);
/** The dot over the logo's "d". */
const OPENCODE_DOT = "▄";
/** A line of a box (OpenCode's composer, a dialog) or of a panel's frame. */
const OPENCODE_FRAME = /[┃╹│┌┐└┘╭╮╰╯]/u;

/**
 * Whether an OpenCode screen is its home screen, which shows no session: OpenCode draws it while it
 * has none open, and opens a session (and with it a screen of turns, with no logo) on the first
 * prompt. From the top, only the logo (and the dot over its "d"), then notices under it (an update),
 * then the composer (rows behind `┃`, closed by `╹▀▀…`) with whatever draft it holds, then the footer
 * (folder, key hints) and the version. A dialog or an autocomplete drawn over it, a toast, or any
 * text above the logo leaves the screen unknown, and this says no.
 */
export function opencodeStartScreenUnused(screen: string): boolean {
  const lines = screen.split("\n").map((line) => line.trim());
  const top = lines.findIndex((line) => line !== "" && line !== OPENCODE_DOT);
  const drawn = (at: number, logo: readonly string[]) => logo.every((row, index) => lines[at + index] === row);
  let below: number;
  if (top >= 0 && drawn(top, OPENCODE_LOGO)) below = top + OPENCODE_LOGO.length;
  else if (top >= 0 && drawn(top, OPENCODE_OPEN) && lines[top + 3] === OPENCODE_DOT && drawn(top + 4, OPENCODE_CODE)) below = top + 7;
  else return false;
  const composer = lines.findIndex((line, index) => index >= below && OPENCODE_FRAME.test(line));
  if (composer < 0 || !lines[composer]!.startsWith("┃")) return false;
  let end = composer;
  while (lines[end]?.startsWith("┃")) end++;
  return /^╹▀+$/u.test(lines[end] ?? "") && !lines.slice(end + 1).some((line) => OPENCODE_FRAME.test(line));
}

/**
 * `? for shortcuts          Gemini 3.8 Flash · high`, the status row under the composer. The left
 * shows shortcuts, cancellation or queue editing hints and can be blank while a panel is open.
 * The right is the display name and the effort word. A mode word may sit in front
 * (`auto · Gemini 4 Hydrogen · medium`). The banner's `Gemini 3.8 Flash (High)` is not this row,
 * and a missing or cut-off row names none.
 */
const AGY_EFFORT = new RegExp(`^(?:${EFFORT}|extra-low)$`, "u");

function promptBoxRules(lines: readonly string[]) {
  let bottom = lines.length - 1;
  while (bottom >= 0 && !AGY_RULE.test(lines[bottom]!)) bottom--;
  let top = bottom - 1;
  while (top >= 0 && !AGY_RULE.test(lines[top]!)) top--;
  return { top, bottom };
}

/** Whether Agy's input box holds its `>` and nothing else, whatever stands under it. */
export function agyPromptBoxBare(screen: string): boolean {
  const lines = screen.split("\n");
  const { top, bottom } = promptBoxRules(lines);
  return top >= 0 && lines.slice(top + 1, bottom).join("").trim() === ">";
}

/**
 * Whether the input box at the bottom of the screen (Agy draws `>`, OmO `❯`) shows just the prompt
 * and any expected text. An unreadable box, dialog or scrolled view returns null.
 */
export function promptBoxEmpty(screen: string, mark: ">" | "❯", expected = "", customStatusRow?: (row: string) => boolean): boolean | null {
  const lines = screen.split("\n");
  const { top, bottom } = promptBoxRules(lines);
  // the status rows under the box: Agy draws one, OmO two or three
  if (top < 0 || lines.slice(bottom + 1).filter((line) => line.trim() !== "").length > 4) return null;
  const box = lines.slice(top + 1, bottom).filter((line) => line.trim() !== "");
  if (box.length === 0 || !box[0]!.trimStart().startsWith(mark)) return null;
  if (mark === ">") {
    const tail = lines.slice(bottom + 1).filter((line) => line.trim() !== "");
    if (!/^\s*\? for shortcuts(?:\s|$)/u.test(tail[0] ?? "") || AGY_TASKS_SUFFIX.test(tail[0]!.replace(AGY_USAGE_SUFFIX, ""))) return null;
    if (tail.length > 1 && (tail.length > 2 || AGY_ACTIVE_HINT.test(tail[1]!) || !customStatusRow?.(tail[1]!))) return null;
  }
  // a narrow terminal wraps the mode hint over up to four rows
  if (mark === ">" && expected && box.length > 1 && box.length <= 4) return box.join("\n").trim() === "> " + expected;
  return box.length === 1 && box[0]!.trim() === (expected ? mark + " " + expected : mark);
}

/**
 * Require Agy's mode hint to match the muted "for shortcuts" label on one
 * paint, aligned with the live box and footer (or one uniform muted style
 * across the hint when `footerless` allows a `statusLine` start screen
 * without that label). A colorless read, mixed styles, or a matching row
 * elsewhere in the history proves nothing.
 */
export function promptBoxHintOnly(screen: string, ansi: string, mark: ">" | "❯", footerless = false): boolean {
  const lines = screen.trimEnd().split(/\r?\n/).map(line => line.trimEnd());
  const { top, bottom } = promptBoxRules(lines);
  if (top < 0 || bottom - top < 2 || bottom - top > 5) return false;
  const live = lines.slice(top);
  const paint = ansi.split(/\r?\n/);
  while (paint.length && !Bun.stripANSI(paint.at(-1)!).trim()) paint.pop();
  const tail = paint.slice(-live.length).join("\n");
  if (tail.split("\x1b").slice(1).some(part => !/^\[[\d;:]*m/u.test(part))) return false;
  const { rows } = screenFromAnsi(tail);
  if (rows.length !== live.length || rows.some((row, i) => row.text !== live[i])) return false;

  const footer = rows.slice(bottom - top + 1).find(row => row.text.trim() !== "");
  const prompt = rows[1]!.text.match(/^\s*[>❯] /u)?.[0];
  if (prompt?.trim() !== mark) return false;
  let label: readonly ScreenCell[];
  if (footer && /^\s*\? for shortcuts(?:\s|$)/u.test(footer.text)) {
    const start = footer.text.indexOf("for shortcuts");
    label = footer.cells.slice(start, start + "for shortcuts".length);
  } else if (footerless) label = rows[1]!.cells.slice(prompt.length);
  else return false;
  const muted = label.find(cell => cell.char.trim());
  if (!muted || (!muted.fg && !muted.dim)) return false;
  const matches = (cell: ScreenCell) => !cell.char.trim() || (cell.fg === muted.fg && cell.dim === muted.dim);
  if (!label.every(matches)) return false;
  return rows.slice(1, bottom - top).every((row, index) => {
    const prefix = index === 0 ? prompt : "  ";
    return row.text.startsWith(prefix)
      && !!row.text.slice(prefix.length).trim() && row.cells.slice(prefix.length).every(matches);
  });
}

/** While background tasks run, Agy (1.5.24) ends the status row with `· N task(s) · /tasks` */
export const AGY_TASKS_SUFFIX = / · \d+ tasks?\(s\) · \/tasks\s*$/u;
/** Opt-in `usageIndicators` (`quota`, `reset`) append ` ▇ 82%`, ` ▇ 82%(3h)`, or ` resets 3h` to the status row */
export const AGY_USAGE_SUFFIX = /(?: ·)?(?: [▁▂▃▄▅▆▇█] \d{1,3}%(?:\([^)\s]+\))?| resets [^\s·]+)\s*$/u;

export function stripAgyFooterSuffixes(row: string): string {
  return row.replace(AGY_TASKS_SUFFIX, "").replace(AGY_USAGE_SUFFIX, "").replace(AGY_TASKS_SUFFIX, "");
}

function agyScreen(lines: string[]): Screen {
  let end = lines.length - 1;
  while (end >= 0 && lines[end]!.trim() === "") end--;
  if (end < 0) return NOTHING;
  // Strip the left hint before checking alignment. Agy can indent the entire
  // footer, including the queue editor hint, just like a model-only row.
  const row = stripAgyFooterSuffixes(lines[end]!).replace(AGY_ACTIVE_HINT, "").replace(/^\s*\? for shortcuts\b/u, "");
  const aligned = /^\s{2,}(\S(?:.*\S)?)\s*$/u.exec(row);
  if (!aligned) return NOTHING;
  const parts = aligned[1]!.split(" · ");
  if (parts.length < 2 || parts.length > 3 || !AGY_EFFORT.test(parts[parts.length - 1]!)) return NOTHING;
  if (parts.length === 3 && /\s/u.test(parts[0]!)) return NOTHING;
  const model = parts.length === 3 ? parts[1]! : parts[0]!;
  if (model === "" || model !== model.trim()) return NOTHING;
  return { model, reasoning_effort: parts[parts.length - 1]! };
}

/**
 * `0.0%/262k (auto)          (provider) model-id • high`, the stats row of Pi's footer: the context
 * figure on the left, the model id its transcript records on the right, then its thinking level
 * when the model reasons (` • thinking off` when that level is off). Pi cuts a right side too wide
 * to fit down to two columns after the stats, with no marker: a row padded by only two may hold a
 * cut-off id, so it names none.
 */
function piScreen(lines: string[]): Screen {
  const found = lastMatch(lines, new RegExp(`(?:\\d+(?:\\.\\d)?%|\\?)/\\d+(?:\\.\\d)?[kM]?(?: \\(auto\\))?(?: • xp)? {3,}(?:\\([^()\\s]+\\) )?(\\S+)(?: • (?:thinking (off)|(${EFFORT})))?(?: → \\S+(?: • \\S+)?)?\\s*$`, "u"));
  if (!found || found[1] === "no-model") return NOTHING;
  return { model: found[1]!, reasoning_effort: found[2] ?? found[3] ?? null };
}

const SCREENS: Partial<Record<ConversationResponse["source"], (lines: string[]) => Screen>> = {
  "agy-transcript": agyScreen,
  "claude-transcript": claudeScreen,
  "codex-transcript": codexScreen,
  "pi-transcript": piScreen,
};

export function readsStartScreen(source: ConversationResponse["source"]): boolean {
  return SCREENS[source] !== undefined;
}

export function startScreenMetadata(source: ConversationResponse["source"], screen: string): Screen {
  return SCREENS[source]?.(screen.split("\n")) ?? NOTHING;
}
