import { displayWidth, firstGraphemeWidth } from "../../../../packages/protocol/secret-prompt.ts";
import type { InteractivePrompt } from "../../../../packages/protocol/protocol.ts";
import { SOLID_RULE_RE, normalizeText, parsedByPublicPrompt } from "../../dialogs/shared.ts";
import { claudeRewindPanelBelow } from "../../dialogs/claude.ts";
import { paneRead } from "../../herdr/client.ts";

export const SUGGESTION_READ_MS = 1_500;

/** Claude's new-session tip in the empty input (`Try "how does <filepath> work?"`), not a suggestion. */
const CLAUDE_TIP_RE = /^Try "/;

/**
 * Claude Code's IDE pill, drawn right after the `❯` while an editor is connected: `[⧉ 3 lines
 * selected] ` or `[⧉ In apps/web/src/foo.ts] ` (Claude Code 2.1.302 matches it as `\[⧉ [^\]\n]+\]`). It is
 * painted in the theme's IDE color, not dim, yet it is no input: typing and Ctrl+K/Ctrl+U leave it.
 */
const CLAUDE_IDE_PILL_RE = /^[ \u00a0]?\[⧉ [^\]\n]+\] ?/;

const withoutIdePill = (afterPrompt: string): string => afterPrompt.replace(CLAUDE_IDE_PILL_RE, " ");

function idePillChars(afterPrompt: string): number {
  const match = CLAUDE_IDE_PILL_RE.exec(afterPrompt);
  return match === null ? 0 : Array.from(match[0]).length;
}

/**
 * Whether an SGR foreground color is a mid grey: bright black (90), 256-color 8 or a grey-ramp
 * step of 64–200 (238–251), or a truecolor grey (r = g = b, 64–200). Claude Code 2.1.350 draws its
 * new-session tip as `38;2;95;95;95` instead of dim; typed text keeps the default color.
 */
function greyForeground(codes: number[], index: number): boolean {
  if (codes[index] === 90) return true;
  if (codes[index] !== 38) return false;
  if (codes[index + 1] === 5) { const n = codes[index + 2]!; return n === 8 || (n >= 238 && n <= 251); }
  if (codes[index + 1] !== 2) return false;
  const [r, g, b] = [codes[index + 2], codes[index + 3], codes[index + 4]];
  return r === g && g === b && r! >= 64 && r! <= 200;
}

/**
 * [text, grey, inverse] runs of an ANSI line: grey is dim (SGR 2) or a grey foreground
 * (greyForeground). SGR 38/48/58 colors are skipped whole: the 2 of `38;2;r;g;b` is a color mode, not dim.
 */
function sgrRuns(line: string): [string, boolean, boolean][] {
  const runs: [string, boolean, boolean][] = [];
  let dim = false;
  let greyFg = false;
  let inverse = false;
  let offset = 0;
  const escape = /\u001b(?:\[([0-?]*)[ -/]*([@-~])|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
  for (const match of line.matchAll(escape)) {
    if (match.index! > offset) runs.push([line.slice(offset, match.index), dim || greyFg, inverse]);
    offset = match.index! + match[0].length;
    if (match[2] !== "m") continue;
    const codes = (match[1] || "0").split(";").map((code) => Number(code || 0));
    for (let index = 0; index < codes.length; index++) {
      const code = codes[index]!;
      if (code === 38 || (code >= 30 && code <= 37) || (code >= 90 && code <= 97) || code === 39) greyFg = greyForeground(codes, index);
      if (code === 38 || code === 48 || code === 58) index += codes[index + 1] === 5 ? 2 : codes[index + 1] === 2 ? 4 : 0;
      else if (code === 0) { dim = false; greyFg = false; inverse = false; }
      else if (code === 22) dim = false;
      else if (code === 2) dim = true;
      else if (code === 27) inverse = false;
      else if (code === 7) inverse = true;
    }
  }
  if (offset < line.length) runs.push([line.slice(offset), dim || greyFg, inverse]);
  return runs;
}

/**
 * The prompt Claude Code suggests next, grey in its empty input box: the `❯` line between the
 * screen's last two rules (the live input box, not an earlier one above a bash-mode input; a named
 * session labels the top one), all of it dim but for Claude's own drawn cursor on its first
 * character. None while anything is typed there (typed text is not dim), for the new-session tip,
 * or for an input box of more than one line.
 */
export function parseClaudeSuggestion(ansi: string): string | null {
  const grey = claudeGreyInput(ansi);
  return grey === null || CLAUDE_TIP_RE.test(grey) ? null : grey;
}

/**
 * What Claude Code's input box shows in grey while it is empty (a suggested prompt, or the
 * new-session tip), null when the box holds typed text or nothing. Only an ANSI read tells grey
 * text from a message: as plain text both are `❯ words`.
 */
function claudeGreyInput(ansi: string): string | null {
  const lines = ansi.split("\n").map((line) => line.replace(/\r$/, ""));
  const plain = lines.map((line) => Bun.stripANSI(line));
  let index = plain.length - 1;
  while (index >= 0 && !SOLID_RULE_RE.test(plain[index]!.trim())) index--;
  index--;
  if (index < 1 || !/^❯[\s\u00a0]/.test(plain[index]!)) return null;
  const top = plain[index - 1]!.trimEnd();
  // a named session's label takes the place of rule characters: the top rule is as wide as the bottom one
  const labeled = BOX_LABELED_RULE_RE.test(top) && displayWidth(top) >= displayWidth(plain[index + 1]!.trim());
  if (!labeled && !SOLID_RULE_RE.test(top.trim())) return null;
  let text = "";
  let seenPrompt = false;
  let cursor = false;
  // Claude's IDE pill before the grey text is neither typed nor suggested
  let pill = idePillChars(plain[index]!.slice(plain[index]!.indexOf("❯") + 1));
  for (const [run, dim, inverse] of sgrRuns(lines[index]!)) {
    for (const character of run) {
      if (!seenPrompt) { if (character === "❯") seenPrompt = true; continue; }
      if (pill > 0) { pill--; continue; }
      const blank = character.trim() === "" || character === "\u00a0";
      // the cursor Claude draws itself sits inverse on the first grey character
      if (!dim && !blank && !(inverse && text.trim() === "" && !cursor)) return null;
      if (!dim && !blank) cursor = true;
      text += character;
    }
  }
  // a cursor over typed text has nothing grey after it
  if (cursor && !sgrRuns(lines[index]!).some(([run, dim]) => dim && run.trim() !== "")) return null;
  const suggestion = text.replace(/\u00a0/g, " ").trim();
  return suggestion === "" ? null : suggestion;
}

/**
 * A labeled rule over an input box: Claude's named session (`──── my-session ─`), and OmO's own
 * box while it works (`── • Running eval (7s • esc to interrupt) ───`), which herdr reports as
 * Claude.
 */
const BOX_LABELED_RULE_RE = /^─{2,}\s.*─$/;

const boxRowText = (line: string) => Bun.stripANSI(line);

/**
 * Claude Code's input box: the rows between the screen's last two rules (a named session labels
 * its rule). "clipped" when only the bottom rule is on screen, as under a draft taller than the
 * pane; null when the screen has no rule at all.
 */
function claudeInputBox(screen: string): { plain: string[]; raw: string[]; width: number } | "clipped" | null {
  const raw = screen.split("\n").map((line) => line.replace(/\r$/, ""));
  const plain = raw.map(line => boxRowText(line).trimEnd());
  const rule = (line: string): boolean => SOLID_RULE_RE.test(line.trim()) || BOX_LABELED_RULE_RE.test(line.trim());
  let end = plain.length - 1;
  while (end >= 0 && !rule(plain[end]!)) end--;
  if (end < 0) return null;
  const width = displayWidth(plain[end]!.trim());
  const boxRule = (line: string): boolean => rule(line) && !/^\s/.test(line) && displayWidth(line.trim()) >= width;
  let start = end - 1;
  while (start >= 0 && !boxRule(plain[start]!)) start--;
  if (start < 0) return "clipped";
  return { plain: plain.slice(start + 1, end), raw: raw.slice(start + 1, end), width };
}

const CLAUDE_TIP_ROW_RE = /^Try "[^"]+"$/;

/** Whether an ANSI read sets no color and no dim anywhere, as Claude Code draws under NO_COLOR. */
function colorless(ansi: string): boolean {
  for (const match of ansi.matchAll(/\u001b\[([0-9;:]*)m/g)) {
    for (const code of (match[1] || "0").split(/[;:]/).map((value) => Number(value || 0))) {
      if (code === 2 || (code >= 30 && code <= 38) || (code >= 40 && code <= 48) || (code >= 90 && code <= 97) || (code >= 100 && code <= 107)) return false;
    }
  }
  return true;
}

/**
 * Whether Claude Code's input box is not known to be empty, so that a paste would land in what is
 * there and the Enter after it send both, or run it as a command: typed text, bash mode (`!`), a
 * box clipped by the pane, or a box that is not a `❯` input. Claude's own grey text (a suggested
 * prompt, its tip, on any number of rows) and its drawn cursor are not a draft. The box is read
 * from the live screen (`live`, a detection read, as the other pending checks); only the viewport
 * read carries colors (`colors`), and the caller passes it only once it is verified to show that
 * live screen (null otherwise): equal words do not prove it, since an older box in a scrolled
 * viewport, or a grey suggestion the user then typed out, reads the same. Without verified colors a
 * box that is not empty is a draft. False when the screen shows no rule at all.
 */
export function claudeInputDraft(live: string, colors: string | null): boolean {
  const box = claudeInputBox(live);
  if (box === null) return false;
  if (box === "clipped" || !box.plain[0]?.startsWith("❯")) return true;
  // Claude's IDE pill after the `❯` is no input (#1096): a box holding only it is empty
  const afterPill = withoutIdePill(box.plain[0]!.slice(1));
  if ([afterPill, ...box.plain.slice(1)].join("\n").replace(/\u00a0/g, " ").trim() === "") return false;
  // a paste or an image Claude folded into a placeholder is content, however it is colored
  if (foldedPlaceholder(box.plain.join("\n"))) return true;
  if (colors === null) return true;
  const shown = claudeInputBox(colors);
  if (shown === null || shown === "clipped" || shown.plain.join("\n") !== box.plain.join("\n")) return true;
  // Under NO_COLOR (#926) the tip is not dim: only its exact form as the box's whole one row, on a
  // screen drawn without any color, tells it from typed words. Typed `Try "…"` reads the same there.
  if (box.plain.length === 1 && CLAUDE_TIP_ROW_RE.test(afterPill.replace(/\u00a0/g, " ").trim()) && colorless(colors)) return false;
  let prompt = false;
  let pill = idePillChars(box.plain[0]!.slice(1));
  let first = true;
  let cursor = false;
  let grey = false;
  for (const row of shown.raw) {
    for (const [run, dim, inverse] of sgrRuns(row)) {
      for (const character of run) {
        if (!prompt) { prompt = character === "❯"; continue; }
        if (pill > 0) { pill--; continue; }
        if (character.trim() === "" || character === "\u00a0") continue;
        if (dim) grey = true;
        // the cursor Claude draws itself sits inverse on the first grey character
        else if (first && inverse) cursor = true;
        else return true;
        first = false;
      }
    }
  }
  // a cursor over a typed character has nothing grey after it
  return cursor && !grey;
}

export function claudeInputEmpty(live: string, colors: string | null): boolean {
  const box = claudeInputBox(live);
  return box !== null && box !== "clipped" && box.plain[0]?.startsWith("❯") === true
    && !claudeInputDraft(live, colors);
}

/** What empties a one-row Claude input box: the row after the cursor, then before it (measured on 2.1.295; Ctrl+Y puts it back). */
export const CLAUDE_CLEAR_INPUT_KEYS = ["ctrl+k", "ctrl+u"];

/**
 * CLAUDE_CLEAR_INPUT_KEYS edit one screen row, so a draft on more rows (a long line wraps), bash
 * mode, a pasted or image placeholder and a box read without colors are not offered: null.
 */
export function claudeClearableDraft(live: string, colors: string | null): string | null {
  if (colors === null || !claudeInputDraft(live, colors)) return null;
  const box = claudeInputBox(live);
  if (box === null || box === "clipped" || box.plain.length !== 1 || !box.plain[0]!.startsWith("❯")) return null;
  if (foldedPlaceholder(box.plain[0]!)) return null;
  const row = boxRowText(box.raw[0]!);
  const shown = claudeInputBox(colors);
  if (shown === null || shown === "clipped" || shown.raw.length !== 1 || boxRowText(shown.raw[0]!) !== row) return null;
  // Claude's IDE pill is not the user's text, and the clearing keys leave it
  const afterPrompt = row.slice(1);
  const pill = CLAUDE_IDE_PILL_RE.exec(afterPrompt)?.[0];
  const draft = pill === undefined ? afterPrompt.replace(/^[ \u00a0]/, "") : afterPrompt.slice(pill.length);
  return draft.trim() === "" ? null : draft;
}

export const INPUT_BOX_SHOWN_CHARS = 200;

/**
 * The live input box (claudeInputBox) as plain text, whole: what a refusal that names no clearable
 * draft records, so a send anyway goes only over exactly that box. null when no box could be read
 * whole (none on screen, or clipped by the pane): such a box cannot be compared, so nothing is sent over it.
 */
export function claudeInputBoxContent(live: string): string | null {
  const box = claudeInputBox(live);
  if (box === null || box === "clipped") return null;
  return box.plain.map((row) => row.replace(/\u00a0/g, " ").trimEnd()).join("\n").trim();
}

/** Preserve blank rows and trailing spaces when deciding whether another key may act on this box. */
export function claudeDraftRows(live: string): string | null {
  const box = claudeInputBox(live);
  return box && box !== "clipped" ? box.raw.map(boxRowText).join("\n") : null;
}

/** Claude Code's placeholder for a paste or an image it folded, whole: `[Pasted text #1 +12 lines]`, `[Pasted text #1]`, `[Image #1]`, `[...Truncated text #1 +40 lines...]`. */
const FOLDED_WHOLE = /\[(?:Pastedtext#\d+(?:\+\d+lines?)?|Image#\d+)\]|\[\.\.\.Truncatedtext#\d+(?:\+\d+lines?)?\.\.\.\]/;
const FOLDED_START = /\[(?:Pastedtext#\d+|Image#\d+|(?:\.\.\.)?Truncatedtext#\d+)/;
const FOLDED_PASTE_ONLY = /^\[(?:Pastedtext#\d+(?:\+(\d+)lines?)?|\.\.\.Truncatedtext#\d+\+(\d+)lines?\.\.\.)\]$/;
const FOLDED_SINGLE_LINE_MIN = 800;

/** Whether the live box holds only a single folded text placeholder consistent with `pasted`. */
export function claudeFoldedPasteMatches(live: string, pasted: string): boolean {
  const box = claudeInputBox(live);
  if (box === null || box === "clipped" || !box.plain[0]?.startsWith("❯")) return false;
  const compact = [withoutIdePill(box.plain[0]!.slice(1)), ...box.plain.slice(1)].join("").replace(/[\s\u00a0]+/g, "");
  const match = FOLDED_PASTE_ONLY.exec(compact);
  if (match === null) return false;
  const normalized = pasted.replace(/\r\n?/g, "\n");
  const extraLines = normalized.split("\n").length - 1;
  const shownLines = match[1] ?? match[2];
  if (shownLines !== undefined) return extraLines > 0 && Number(shownLines) === extraLines;
  return extraLines === 0 && normalized.length >= FOLDED_SINGLE_LINE_MIN;
}

/** How far Claude Code's text reaches across its box: two columns short of the rule (2.1.351 never draws past them). */
const CLAUDE_RIGHT_MARGIN = 2;

/**
 * Claude Code 2.1.330 in a 41-column terminal can draw a plain paste in
 * 37-column chunks, hiding a space at either end of a chunk. A middle row
 * can then look two columns short. Only accept that layout when every row
 * matches the exact chunk of the original, including its indentation.
 * This additional check is only for the first Enter after a verified paste.
 */
export function claudeWrappedPasteMatches(live: string, pasted: string): boolean {
  // Restrict the column calculation to printable, single-width ASCII with
  // individual word separators. Never erase a typed indent, tab or newline.
  if (!/^[!-~]+(?: [!-~]+)+$/u.test(pasted)) return false;
  const box = claudeInputBox(live);
  if (!box || box === "clipped" || box.plain.length < 3 || !/^❯[ \u00a0]/u.test(box.plain[0]!)) return false;
  const width = box.width - CLAUDE_RIGHT_MARGIN - 2;
  if (width < 1 || Math.ceil(pasted.length / width) !== box.plain.length) return false;
  let hidden = false;
  for (const [index, row] of box.plain.entries()) {
    if (index !== 0 && !row.startsWith("  ")) return false;
    const chunk = pasted.slice(index * width, (index + 1) * width);
    if (chunk.startsWith(" ")) hidden = true;
    if (row.slice(2) !== chunk.trim()) return false;
  }
  return hidden;
}

/**
 * Whether Claude Code's box rows spell `text`: the one place that knows what Claude's layout and herdr's read of it
 * change. A row soft-wraps where the text reaches Claude's right margin, inside a word or at a space the wrap then
 * takes, and the next row is indented two columns. At the end, whitespace may be missing: herdr's read drops the
 * spaces and tabs that end a row, Claude drops whitespace that ends a message itself, and the row after a full one,
 * where Claude moves its cursor, reads empty. Anything else, such as a row cut short before the margin or an empty
 * row after a short one, is an edit. A row one column short of the margin is full only when the text goes on with
 * whitespace the read dropped, or with a wide character that did not fit the last column. `widths` are the rows'
 * drawn widths, prompt included; with `anyWrap` any row may continue the one before (a
 * copy Claude put back, laid out at another width). With `rawRows` a continuation row may also be read with its indent
 * (Send anyway's `over` holds the box's rows as drawn); otherwise the indent is layout, taken off once, never text.
 * Walked over the set of places the text can be at, never a regex: one built from the rows backtracks exponentially
 * over a box of blank rows.
 */
function rowsSpell(rows: readonly string[], widths: readonly number[], boxWidth: number, text: string, anyWrap: boolean, rawRows = false): boolean {
  const edge = boxWidth - CLAUDE_RIGHT_MARGIN;
  const beforeEmpty = rows.length > 1 && rows.at(-1)!.trim() === "" ? widths.at(-2)! : -1;
  const last = beforeEmpty >= edge - 1 ? rows.length - 1 : rows.length;
  const droppedColumn = last < rows.length && beforeEmpty < edge;
  let at = new Set([0]);
  for (let index = 0; index < last && at.size > 0; index++) {
    const next = new Set<number>();
    const shown = rows[index]!;
    const prevWidth = index > 0 ? widths[index - 1]! : 0;
    const indented = index > 0 && shown.startsWith("  ");
    for (const row of indented ? (rawRows ? [shown.slice(2), shown] : [shown.slice(2)]) : [shown]) {
      const firstWord = row.match(/^\S+/)?.[0] ?? "";
      const charWrap = index > 0 && row.length > 0 && (anyWrap || prevWidth >= edge);
      const wordWrap = charWrap || (index > 0 && firstWord.length > 0 && prevWidth + 1 + displayWidth(firstWord) > edge);
      const oneShort = index > 0 && row.length > 0 && prevWidth === edge - 1;
      for (const from of at) {
        const starts = index === 0 ? [from] : text[from] === "\n" ? [from + 1]
          : text[from] === " " ? (wordWrap ? [from, from + 1] : [])
            : charWrap || (oneShort && firstGraphemeWidth(text.slice(from)) === 2) ? [from] : [];
        for (const start of starts) if (text.startsWith(row, start)) next.add(start + row.length);
      }
    }
    at = next;
  }
  return [...at].some((from) => {
    const rest = text.slice(from);
    return rest.trim() === "" && (!droppedColumn || rest.length > 0);
  });
}

/** Whether `live` holds `over + pasted` after Claude echoes a Send anyway paste, as rowsSpell reads a box. */
export function claudeSendAnywayMatches(live: string, over: string, pasted: string): boolean {
  const box = claudeInputBox(live);
  if (box === null || box === "clipped") return false;
  const rows = box.raw.map((raw) => boxRowText(raw).replace(/\u00a0/g, " "));
  return rowsSpell(rows, box.plain.map(displayWidth), box.width, (over + pasted).replace(/\u00a0/g, " "), false, true);
}

/**
 * Claude wraps its box at the pane's width, also inside a placeholder, between words or inside one, any number of
 * times: the text is read with every space and row break taken out, as are the placeholder patterns. Only the whole
 * placeholder counts (`whole`, for Send anyway: a typed `[Image #1` is not one); the draft checks take its start.
 */
export function foldedPlaceholder(text: string, whole = false): boolean {
  return (whole ? FOLDED_WHOLE : FOLDED_START).test(text.replace(/\s+/g, ""));
}

/**
 * The box a refusal may offer to send anyway over, and a send anyway may go over (claudeDraftRows),
 * or null where it may not: a paste or an image Claude Code folded into a placeholder (`[Pasted text #1 +12
 * lines]`, `[Image #1]`) hides what it holds, so the user cannot see what the Enter would send along
 * with the message (#3563).
 */
export function claudeSendAnywayBox(live: string): string | null {
  const content = claudeDraftRows(live);
  return content === null || foldedPlaceholder(content, true) ? null : content;
}

/**
 * Whether Claude Code's rewind dialog is open: the screen ends in its panel and Claude's own input box
 * is not drawn under it (the dialog takes its place in every recorded state). A reply that draws the
 * panel has the box under it, and must not hold the pane's sends; rules above the panel (an earlier
 * reply's) are no box.
 */
export function claudeRewindOpen(screen: string): boolean {
  const below = claudeRewindPanelBelow(screen);
  return below !== null && claudeInputBoxContent(below) === null;
}

export function shownInputBox(content: string): string {
  return content.length > INPUT_BOX_SHOWN_CHARS ? `${content.slice(0, INPUT_BOX_SHOWN_CHARS)}…` : content;
}

export function claudeInputBoxText(live: string): string {
  return shownInputBox(claudeInputBoxContent(live) ?? "");
}

/**
 * The chat's own last message back in Claude Code's input box as typed text, where Claude puts it
 * when the send right before is cancelled: `sent` when the box is a draft (`claudeInputDraft`, so
 * typed text on a verified viewport) holding exactly it — the `❯` of the first row dropped, the
 * wrapped rows joined with nothing (a split word) or one space (a wrap between words), each row's
 * own spaces as they are (U+00A0 read as a space). Anything else a
 * draft could be — bash mode, a clipped box, a `[Pasted text #`/`[Image #` placeholder, other or
 * edited words — and a box that is no known draft, unverified colors or nothing sent answer null.
 */
export function claudeRestoredDraft(live: string, colors: string | null, sent: string | null, forWrite = false): string | null {
  if (sent === null || sent.trim() === "" || colors === null || !claudeInputDraft(live, colors)) return null;
  const box = claudeInputBox(live);
  if (box === null || box === "clipped" || !box.plain[0]?.startsWith("❯")) return null;
  if (foldedPlaceholder(box.plain.join("\n"))) return null;
  const rows = box.raw.map((raw, index) => {
    const row = boxRowText(raw);
    return (index === 0 ? withoutIdePill(row.slice(1)).replace(/^[ \u00a0]/, "") : row).replace(/\u00a0/g, " ");
  });
  // At a write only a wrap Claude's margin forced is one; a copy Claude put back may have been laid out at another width.
  return rowsSpell(rows, box.plain.map(displayWidth), box.width, sent.replace(/\u00a0/g, " "), !forWrite) ? sent : null;
}

/**
 * Whether a colored read shows the live screen. Without scroll from herdr (herdr-core), the two reads must be the same
 * height and, from `from` rows above the bottom down (the rows the decision reads: Claude's box and what is under it,
 * claudeBoxRows), the same text: the colored read and the text read may lay out rows above them a row apart after a
 * redraw (#4321). Without `from`, the whole screen.
 */
export function viewportShowsLive(scrollBefore: { offset_from_bottom: number } | null, scrollAfter: { offset_from_bottom: number } | null,
  colors: string, before: string, live: string, from?: number | null): boolean {
  const atBottom = scrollBefore !== null && scrollAfter !== null
    ? scrollBefore.offset_from_bottom === 0 && scrollAfter.offset_from_bottom === 0
    : scrollBefore === null && scrollAfter === null && sameBottom(screenLines(colors).split("\n"), screenLines(live).split("\n"), from);
  if (!atBottom) return false;
  if (live === before) return true;
  return from !== undefined && from !== null && sameBottom(screenLines(before).split("\n"), screenLines(live).split("\n"), from);
}

/** Whether two plain screen reads have identical Claude input box and footer rows (from `from` rows above the bottom). */
export function samePlainBottom(a: string, b: string, from: number | null): boolean {
  if (a === b) return true;
  if (from === null || from <= 0) return false;
  const la = screenLines(a).split("\n"), lb = screenLines(b).split("\n");
  return la.length >= from && lb.length >= from && la.slice(-from).join("\n") === lb.slice(-from).join("\n");
}

/** Whether two ANSI screen reads have identical colors and text from `from` rows above the bottom down. */
export function sameAnsiBottom(a: string, b: string, from: number | null): boolean {
  if (a === b) return true;
  if (from === null || from <= 0) return false;
  const trim = (s: string): string[] => {
    const rows = s.split(/\r?\n/).map((line) => line.trimEnd());
    while (rows.length > 0 && Bun.stripANSI(rows.at(-1)!).trim() === "") rows.pop();
    return rows;
  };
  const la = trim(a), lb = trim(b);
  return la.length >= from && lb.length >= from && la.slice(-from).join("\n") === lb.slice(-from).join("\n");
}

function sameBottom(colors: string[], live: string[], from?: number | null): boolean {
  if (from === undefined || from === null) return colors.join("\n") === live.join("\n");
  return colors.length === live.length && colors.slice(-from).join("\n") === live.slice(-from).join("\n");
}

/** How many rows from the bottom Claude's input box starts (its top rule), or null without a whole box. */
export function claudeBoxRows(screen: string): number | null {
  const plain = screenLines(screen).split("\n");
  const rule = (line: string): boolean => SOLID_RULE_RE.test(line.trim()) || BOX_LABELED_RULE_RE.test(line.trim());
  let end = plain.length - 1;
  while (end >= 0 && !rule(plain[end]!)) end--;
  if (end < 0) return null;
  const width = displayWidth(plain[end]!.trim());
  let start = end - 1;
  while (start >= 0 && !(rule(plain[start]!) && !/^\s/.test(plain[start]!) && displayWidth(plain[start]!.trim()) >= width)) start--;
  return start < 0 ? null : plain.length - start;
}

const screenLines = (text: string): string => Bun.stripANSI(text)
  .split(/\r?\n/).map((line) => line.trimEnd()).join("\n").trimEnd();

/**
 * Whether a colored read of the history's last rows (`recent`, as many as the viewport has) shows
 * the live screen, so claudeInputDraft may take its colors while the viewport is scrolled into the
 * history: herdr's history ends with the live screen whatever the viewport shows, so only a redraw
 * between the reads can tell them apart. Its text equal to the live screen, every live read taken
 * before and between the colored ones (`lives`) the same, and a second colored read, the last of all,
 * identical to the first, colors included, rule one out: a suggestion accepted with Tab keeps its words
 * and changes only its colors.
 */
export function historyEndShowsLive(colors: string, colorsAfter: string, lives: readonly string[]): boolean {
  // a read without any color (NO_COLOR, a monochrome terminal) cannot tell Claude's tip from the same
  // words typed: a scrolled box keeps refusing as a draft, as it did before it was read from the history
  return colors === colorsAfter && !colorless(colors) && lives.length > 0 && lives.every((live) => live === lives[0])
    && screenLines(colors) === screenLines(lives[0]!);
}

export function isClaudeHeld(prompt: InteractivePrompt): boolean {
  return parsedByPublicPrompt.get(prompt)?.responder === "claude-held";
}

/**
 * Whether a held-message card was read off Claude's own grey text. Claude's hint outlasts the
 * message for a moment (sent or cleared in the terminal), over a box that is empty again and shows
 * its tip or a suggested prompt: Enter there sends Claude's suggestion and Ctrl+C asks to leave
 * Claude. A read that fails or shows no box says nothing, and the card stays.
 * herdr gives colors for the viewport alone (an ANSI read of "detection", the live screen the card
 * is read from, carries no escapes: measured on 0.9.3), and a viewport scrolled into the history
 * can show an older box. So the grey text counts only when it is the very text the card took for
 * the message.
 */
export async function claudeHeldIsGrey(paneId: string, prompt: InteractivePrompt): Promise<boolean> {
  if (!isClaudeHeld(prompt)) return false;
  const same = (text: string | null): boolean => text !== null && normalizeText(text) === normalizeText(prompt.body ?? "");
  return paneRead({ paneId, source: "visible", format: "ansi", timeoutMs: SUGGESTION_READ_MS })
    .then((read) => same(claudeGreyInput(read.text)), () => false);
}
