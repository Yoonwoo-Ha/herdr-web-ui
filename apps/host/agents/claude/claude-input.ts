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
const isRule = (line: string): boolean => SOLID_RULE_RE.test(line.trim()) || BOX_LABELED_RULE_RE.test(line.trim());

const boxRowText = (line: string) => Bun.stripANSI(line);

interface ClaudeBoxRows { plain: string[]; raw: string[]; width: number }

/**
 * Claude Code's input box: the rows between the screen's last two rules (a named session labels
 * its rule). "clipped" when only the bottom rule is on screen, as under a draft taller than the
 * pane; null when the screen has no rule at all.
 */
function claudeInputBox(screen: string): ClaudeBoxRows | "clipped" | null {
  const box = claudeBoxParts(screen);
  return box?.cut ? "clipped" : box;
}

/** claudeInputBox with the rows of a clipped one too: `cut`, those from the edge of the screen down. */
function claudeBoxParts(screen: string): ClaudeBoxRows & { cut: boolean } | null {
  const raw = screen.split("\n").map((line) => line.replace(/\r$/, ""));
  const plain = raw.map(line => boxRowText(line).trimEnd());
  let end = plain.length - 1;
  while (end >= 0 && !isRule(plain[end]!)) end--;
  if (end < 0) return null;
  const width = displayWidth(plain[end]!.trim());
  const boxRule = (line: string): boolean => isRule(line) && !/^\s/.test(line) && displayWidth(line.trim()) >= width;
  let start = end - 1;
  while (start >= 0 && !boxRule(plain[start]!)) start--;
  return { plain: plain.slice(start + 1, end), raw: raw.slice(start + 1, end), width, cut: start < 0 };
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

/** How `claude --ax-screen-reader` starts its prompt: `$` and two columns, or `$` alone. A message's own `$ ` keeps its one. */
const READER_PROMPT_RE = /^\$(?:\s{2}|\s*$)/;

/** The rows of a screen without Claude's box, and those of them that start as that prompt does. */
function claudeReaderRows(live: string): { rows: string[]; prompts: number[] } {
  const rows = claudeInputBox(live) === null ? screenLines(live).split("\n") : [];
  return { rows, prompts: rows.flatMap((row, at) => READER_PROMPT_RE.test(row) ? [at] : []) };
}

/** The rows above the last prompt. Claude can leave old prompts among them, and prints on behind each (2.1.354). */
export function claudeReaderPast(live: string): string[] {
  const { rows, prompts } = claudeReaderRows(live);
  return rows.slice(0, prompts.at(-1) ?? 0);
}

/**
 * The live prompt, from its `$` down to the screen's end. `past`: the rows above it when a paste went in. Some may have
 * left at the top since; the first prompt that is not one of theirs is live, whatever stands in it. Without `past` it is
 * the last. Null when only old ones are there: a screen just cleared, which the runtime fills up from the history.
 */
function claudeReaderBody(live: string, past?: readonly string[]): string[] | null {
  const { rows, prompts } = claudeReaderRows(live);
  if (!past) return prompts.length === 0 ? null : rows.slice(prompts.at(-1));
  const old = past.filter((row) => READER_PROMPT_RE.test(row));
  /** Whether the first `count` prompts on the screen are old ones, from the one at `from` on. */
  const areOld = (count: number, from: number): boolean => from >= 0 && prompts.slice(0, count).every((at, i) => rows[at] === old[from + i]);
  let last = prompts.length - 1;
  while (last > 0 && !areOld(last, old.length - last)) last--;
  const at = prompts[last];
  if (at === undefined) return null;
  // the same words again: new only where the empty prompt stood, under the same rows, with none lost but at the top
  const inPlace = at > 0 && rows.length > past.length && rows.slice(0, at).every((row, i) => row === past[past.length - at + i]);
  return inPlace || !old.some((_, from) => areOld(last + 1, from)) ? rows.slice(at) : null;
}

/**
 * What stands behind that prompt, as Claude's box would hold it: `❯` alone, or `❯ ` and the words. A row that wraps goes on
 * without an indent.
 */
export function claudeReaderPrompt(live: string, past?: readonly string[]): string | null {
  const body = claudeReaderBody(live, past);
  return body && `❯${body.join("\n").slice(1).replace(/\u00a0/g, " ").trimEnd()}`;
}

/** Whether that prompt holds `pasted` and nothing else, blanks aside: where a row wraps, one is missing. */
export function claudeReaderPasteMatches(live: string, pasted: string, past: readonly string[] = []): boolean {
  const compact = (text: string): string => text.normalize("NFC").replace(/\s+/gu, "");
  const ours = compact(`$${pasted.replace(CLAUDE_UNDRAWN_RE, "").replace(CLAUDE_DIRECTION_RE, "\ufffd")}`);
  return ours !== "$" && compact(claudeReaderBody(live, past)?.join("") ?? "") === ours;
}

/** Claude Code's placeholder for a paste or an image it folded, whole: `[Pasted text #1 +12 lines]`, `[Pasted text #1]`, `[Image #1]`, `[...Truncated text #1 +40 lines...]`. */
const FOLDED_WHOLE = /\[(?:Pastedtext#\d+(?:\+\d+lines?)?|Image#\d+)\]|\[\.\.\.Truncatedtext#\d+(?:\+\d+lines?)?\.\.\.\]/;
const FOLDED_START = /\[(?:Pastedtext#\d+|Image#\d+|(?:\.\.\.)?Truncatedtext#\d+)/;
const FOLDED_PASTE_ONLY = /^\[(?:Pastedtext#\d+(?:\+(\d+)lines?)?|\.\.\.Truncatedtext#\d+\+(\d+)lines?\.\.\.)\]$/;
const FOLDED_SINGLE_LINE_MIN = 800;

/** Whether the live box, or the prompt of a Claude without one, holds only a single folded text placeholder consistent with `pasted`. */
export function claudeFoldedPasteMatches(live: string, pasted: string, past?: readonly string[]): boolean {
  const box = claudeInputBox(live);
  const rows = box === null ? claudeReaderPrompt(live, past)?.split("\n") : box === "clipped" ? undefined : box.plain;
  if (!rows?.[0]?.startsWith("❯")) return false;
  const compact = [withoutIdePill(rows[0].slice(1)), ...rows.slice(1)].join("").replace(/[\s\u00a0]+/g, "");
  const match = FOLDED_PASTE_ONLY.exec(compact);
  if (match === null) return false;
  const normalized = pasted.replace(/\r\n?/g, "\n");
  const extraLines = normalized.split("\n").length - 1;
  const shownLines = match[1] ?? match[2];
  if (shownLines !== undefined) return extraLines > 0 && Number(shownLines) === extraLines;
  return extraLines === 0 && normalized.length >= FOLDED_SINGLE_LINE_MIN;
}

/** Columns of its box Claude Code never writes on: the `❯ ` or the indent before a row, and two inside the rule. */
const CLAUDE_BOX_MARGIN = 4;

/** Invisible characters Claude Code never draws. It keeps them until the Enter, and then takes them out of the message itself. */
const CLAUDE_UNDRAWN_RE = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u1160\u180e\u200b\u200e\u200f\u2060-\u2065\u206a-\u206f\ufeff\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e001f}]/gu;
/** The marks that turn the direction of writing, which it draws as `\ufffd`. A message of several rows with one is cut to its first. */
const CLAUDE_DIRECTION_RE = /[\u061c\u202a-\u202e\u2066-\u2069]/g;
/** What its box does not draw either: a soft hyphen, an Arabic number sign, a variation selector on a character that takes none. */
const CLAUDE_BOX_UNDRAWN_RE = /[\u00ad\u0600-\u0605\u06dd\u070f\u08e2]|(?<!\p{Emoji})[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?!\u20e3)/gu;
/** A zero-width joiner that joins nothing. It is drawn inside an emoji, and after an Indic virama. */
const LOOSE_JOINER_RE = /(?<![\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca\u200d])\u200d+$/;

/**
 * `text` as Claude Code's box shows a paste of it: a tab is four spaces, an accent is composed, and what it does not draw is
 * left out, so that a message with a zero-width space gets its Enter too. Nothing else is: an emoji never equals its parts.
 * Measured character by character on 2.1.330, 2.1.353 and 2.1.354; Herdr 1 and herdr-core read the same.
 */
function claudePasted(text: string): string {
  const shown = text.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(CLAUDE_UNDRAWN_RE, "").replace(CLAUDE_BOX_UNDRAWN_RE, "")
    .replace(CLAUDE_DIRECTION_RE, "\ufffd").replace(/[\u2028\u2029]/g, " ").normalize("NFC");
  return shown.includes("\u200d") ? Array.from(graphemes.segment(shown), ({ segment }) => segment.replace(LOOSE_JOINER_RE, "")).join("") : shown;
}

/**
 * The rows Claude Code draws `text` on in a box as wide as `width`, without their indent. This is Claude's own rule
 * (`wrapAnsi(text, columns, { hard: true, trim: false })`, each continuation row drawn with `trimStart()`; read in 2.1.330,
 * matched on 2.1.330, 2.1.353 and 2.1.354 from 40 to 250 columns), not a width compared per row: the space after a row that
 * is exactly full goes to the next row, where it is not drawn but still takes a column, so that row breaks one column
 * sooner (#6966). `lead`: such spaces the first row starts with. `full`: the last row reaches the margin, any spaces that
 * end it included. `shown`: what is drawn accounts for every break (breakShown).
 */
function claudeLayout(text: string, width: number, lead = 0): { rows: string[]; full: boolean; shown: boolean } {
  const columns = Math.max(1, width - CLAUDE_BOX_MARGIN);
  const drawn = (" ".repeat(lead) + claudePasted(text)).split("\n")
    .flatMap((line) => wrapped(line, columns).map((row, index) => ({ row, soft: index > 0 })));
  const end = drawn.map(({ row }) => row.trim() !== "").lastIndexOf(true);
  return {
    rows: drawn.map(({ row, soft }, index) => (soft || (index === 0 && lead > 0) ? row.trimStart() : row).replace(/\u00a0/g, " ")),
    full: Bun.stringWidth(drawn.at(-1)!.row) >= columns,
    shown: drawn.slice(0, Math.max(0, end)).every((row, index) => breakShown(row, drawn[index + 1]!, columns)),
  };
}

interface LaidRow { row: string; soft: boolean }

/**
 * Whether the break between two rows can be told from what is drawn of them: a line break, or a wrap that takes one space at
 * most and comes where the next word, or character, did not fit after the drawn text. Any other hides spaces, and a draft
 * typed differently there looks the same. The spaces that end a line (a tab is drawn as spaces) are hidden too, but no word
 * can be: only those a wrap put on a row of their own do not count, as that blank row can be a line break somebody typed.
 */
function breakShown({ row, soft }: LaidRow, next: LaidRow, columns: number): boolean {
  const text = (soft ? row.trimStart() : row).trimEnd();
  const spaces = row.length - row.trimEnd().length;
  if (!next.soft) return spaces === 0 || ((text !== "" || !soft) && /^ +$/.test(row.slice(-spaces)));
  const after = next.row.trimStart();
  const hidden = spaces + next.row.length - after.length;
  const width = Bun.stringWidth(text);
  if (hidden === 0) return width >= columns || (width === columns - 1 && firstGraphemeWidth(after) === 2);
  return hidden === 1 && width + 1 + Bun.stringWidth(/^\S*/.exec(after)![0]) > columns;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Stand for a cluster of one and of two columns while a line is wrapped. */
const NARROW_CELL = "\ue000";
const WIDE_CELL = "\u3400";

/** One line wrapped as Claude Code wraps it. wrapAnsi can cut a cluster of several characters (a joined emoji) in two at the edge; Claude hands it each as one cell. */
function wrapped(line: string, columns: number): string[] {
  const clusters: string[] = [];
  const cells = Array.from(graphemes.segment(line), ({ segment }) => {
    if (segment.length === 1 && segment !== NARROW_CELL && segment !== WIDE_CELL) return segment;
    const width = Bun.stringWidth(segment);
    if (width !== 1 && width !== 2) return segment;
    clusters.push(segment);
    return width === 1 ? NARROW_CELL : WIDE_CELL;
  }).join("");
  let at = 0;
  return Bun.wrapAnsi(cells, columns, { hard: true, trim: false }).split("\n")
    .map((row) => row.replace(/[\ue000\u3400]/g, () => clusters[at++]!));
}

/**
 * Whether `drawn`, box rows without their indent, are `laid`. Whitespace that ends a row may be missing, as may blank rows
 * at the end: herdr's read drops the spaces that end a row, and Claude the whitespace that ends a message. One blank row
 * more is only the cursor's, after a full row.
 */
function drawnAs(drawn: readonly string[], laid: { rows: readonly string[]; full: boolean }): boolean {
  const extra = laid.full && drawn.length === laid.rows.length + 1 && drawn.at(-1)!.trim() === "";
  const rows = extra ? drawn.slice(0, -1) : drawn;
  return rows.length <= laid.rows.length
    && laid.rows.every((row, index) => row.startsWith(rows[index] ?? "") && row.slice(rows[index]?.length ?? 0).trim() === "");
}

/** Claude's box rows as drawn, a no-break space read as a space. */
const drawnRows = (box: { raw: string[] }): string[] => box.raw.map((row) => boxRowText(row).normalize("NFC").replace(/\u00a0/g, " "));

/** Box rows without the two columns Claude indents a continuation row by, or null when one is not indented. */
const unindented = (rows: readonly string[]): string[] | null =>
  rows.every((row) => row.trim() === "" || row.startsWith("  ")) ? rows.map((row) => row.slice(2)) : null;

/**
 * Whether box rows spell `text` wrapped at any width, inside a word or at one space: a copy Claude put back may have been
 * laid out at another width. Only for showing it, never before a write. Walked over the set of places the text can be at,
 * never a regex: one built from the rows backtracks exponentially over a box of blank rows.
 */
function rowsSpell(rows: readonly string[], text: string): boolean {
  let at = new Set([0]);
  for (const [index, row] of rows.entries()) {
    const next = new Set<number>();
    for (const from of at) {
      const starts = index === 0 ? [from] : text[from] === "\n" ? [from + 1] : text[from] === " " ? [from, from + 1] : row === "" ? [] : [from];
      for (const start of starts) if (text.startsWith(row, start)) next.add(start + row.length);
    }
    at = next;
  }
  return [...at].some((from) => text.slice(from).trim() === "");
}

/**
 * Whether `live` holds `over + pasted` after Claude echoes a Send anyway paste. `over` is the box as it was drawn
 * (claudeDraftRows): its rows stay as they were but for the last, which the paste goes on from. Where that one continues a
 * row, a space may be hidden at its start.
 */
export function claudeSendAnywayMatches(live: string, over: string, pasted: string): boolean {
  const box = claudeInputBox(live);
  if (box === null || box === "clipped") return false;
  const rows = drawnRows(box);
  const before = over.normalize("NFC").replace(/\u00a0/g, " ").split("\n");
  const last = before.pop()!;
  if (before.some((row, index) => rows[index] !== row)) return false;
  const [first, ...more] = rows.slice(before.length);
  const rest = unindented(more);
  if (first === undefined || rest === null || first.slice(0, 2).padEnd(2) !== last.slice(0, 2).padEnd(2)) return false;
  return (before.length > 0 ? [0, 1] : [0]).some((lead) => drawnAs([first.slice(2), ...rest], claudeLayout(last.slice(2) + pasted, box.width, lead)));
}

/** Claude's `❯` box holding typed text: its rows without `❯` and indent, and how Claude lays `text` out in it. Null for any other box. */
function claudeTyped(live: string, text: string): { rows: string[]; laid: ReturnType<typeof claudeLayout> } | null {
  const box = claudeInputBox(live);
  if (box === null || box === "clipped" || !box.plain[0]?.startsWith("❯") || foldedPlaceholder(box.plain.join("\n"))) return null;
  const [first, ...more] = drawnRows(box);
  const rest = unindented(more);
  if (rest === null) return null;
  const typed = first!.slice(1).replace(/^ /, "");
  // Claude lays its IDE pill out as if it were typed before the text
  const pill = CLAUDE_IDE_PILL_RE.exec(typed)?.[0].trimEnd();
  return { rows: [typed, ...rest], laid: claudeLayout(pill === undefined ? text : `${pill} ${text}`, box.width) };
}

/**
 * Whether the live box shows all of `pasted` as Claude Code draws it, for the first Enter after a verified paste into an
 * empty box and nothing later: spaces at a wrap can be hidden.
 */
export function claudePasteMatches(live: string, pasted: string): boolean {
  const typed = claudeTyped(live, pasted);
  return typed !== null && drawnAs(typed.rows, typed.laid);
}

/** The fewest rows Claude Code draws of a box it scrolls (2.1.330 and 2.1.354 in a 12-row pane). */
const SCROLLED_ROWS_MIN = 3;

/**
 * Whether the live box shows the end of `pasted`, its first rows not on screen: Claude scrolls a box taller than about
 * half the pane, drawing the last rows while the cursor is at the end, and no `❯`, which is on the first. Never enough by
 * itself: a change in a hidden row looks the same, so the caller must know that nothing else was typed (PasteWatch).
 */
export function claudePasteEndMatches(live: string, pasted: string): boolean {
  const box = claudeInputBox(live);
  if (box === null || box === "clipped" || box.raw.length < SCROLLED_ROWS_MIN || foldedPlaceholder(box.plain.join("\n"))) return false;
  const rows = unindented(drawnRows(box));
  const laid = claudeLayout(pasted.trimEnd(), box.width).rows;
  return rows !== null && rows.length < laid.length && drawnAs(rows, { rows: laid.slice(-rows.length), full: false });
}

/**
 * For a clipped box whose rows on screen are the last ones of `pasted`: `lines`, how many of the terminal's rows hold the
 * whole of it, and `words`, what it then holds. Null for any other screen. Claude's classic display never scrolls its box: it
 * draws every row, and the first of them leave a low pane at the top. Never enough by itself, as claudePasteEndMatches.
 */
export function claudePasteCut(live: string, pasted: string): { lines: number; words: string } | null {
  const box = claudeBoxParts(live);
  if (!box?.cut) return null;
  const laid = claudeLayout(pasted.trimEnd(), box.width).rows;
  const drawn = drawnRows(box);
  // only the rule itself may have left
  const rows = unindented([drawn[0]?.replace(/^❯ ?/, "  ") ?? "", ...drawn.slice(1)]);
  while (rows?.at(-1)?.trim() === "") rows.pop();
  if (!rows?.length || !drawnAs(rows, { rows: laid.slice(-rows.length), full: false })) return null;
  return { lines: live.split("\n").length + laid.length + 2, words: `❯ ${laid.join("\n")}` };
}

/**
 * The screen `live` under the rows that left it at the top, from a read of the terminal's stored rows, which end in the
 * screen. Null when `stored` does not: Claude has drawn between the two reads, or the pane has another size since.
 */
export function claudeTallScreen(live: string, stored: string): string | null {
  const screen = screenLines(live).split("\n"), rows = screenLines(stored).split("\n");
  const above = rows.slice(0, -screen.length);
  return rows.slice(above.length).join("\n") === screen.join("\n") ? [...above, live].join("\n") : null;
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
  const typed = claudeTyped(live, sent);
  if (typed === null) return null;
  const { rows, laid } = typed;
  // Before a write the rows must be the ones Claude draws at this width, every break told by what they show: a later draft
  // can differ from `sent` where one is not. A copy only shown may still be laid out at another width.
  if (drawnAs(rows, laid) && (!forWrite || laid.shown)) return sent;
  return !forWrite && rowsSpell([withoutIdePill(` ${rows[0]!}`).slice(1), ...rows.slice(1)], claudePasted(sent).replace(/\u00a0/g, " ")) ? sent : null;
}

/**
 * Whether a colored read shows the live screen. Without scroll from herdr (herdr-core), the two reads must be the same
 * height and, from `from` rows above the bottom down (the rows the decision reads: Claude's box and what is under it,
 * claudeBoxRows), the same text but for Claude's counts (uncounted): the colored read and the text read may lay out rows
 * above them a row apart after a redraw (#4321). Without `from`, the whole screen.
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

/**
 * The last `from` rows, Claude's box and what it draws below it, each number below the box's bottom rule read as the same
 * one: a Claude at work counts on there several times a second (`263 background tasks`, `waiting on 4 shells`) with
 * nothing in its box changing (#7442). The box itself, every other word, a row that comes or goes and the colors stay as
 * they are. Only for whether two reads show the same box: what a read shows is told from that read, numbers and all.
 */
function uncounted(rows: readonly string[], from: number): string {
  const shown = rows.slice(-from);
  let bottom = shown.length - 1;
  while (bottom >= 0 && !isRule(Bun.stripANSI(shown[bottom]!))) bottom--;
  return shown.map((row, index) => bottom >= 0 && index > bottom ? row.replace(/(\u001b\[[\d;:]*m)|\d+/g, (_, color?: string) => color ?? "0") : row).join("\n");
}

/** Whether two plain screen reads show the same Claude input box and, but for its counts, the same below it (from `from` rows above the bottom). */
export function samePlainBottom(a: string, b: string, from: number | null): boolean {
  if (a === b) return true;
  if (from === null || from <= 0) return false;
  const la = screenLines(a).split("\n"), lb = screenLines(b).split("\n");
  return la.length >= from && lb.length >= from && uncounted(la, from) === uncounted(lb, from);
}

/** The same for two ANSI screen reads, colors included. */
export function sameAnsiBottom(a: string, b: string, from: number | null): boolean {
  if (a === b) return true;
  if (from === null || from <= 0) return false;
  const trim = (s: string): string[] => {
    const rows = s.split(/\r?\n/).map((line) => line.trimEnd());
    while (rows.length > 0 && Bun.stripANSI(rows.at(-1)!).trim() === "") rows.pop();
    return rows;
  };
  const la = trim(a), lb = trim(b);
  return la.length >= from && lb.length >= from && uncounted(la, from) === uncounted(lb, from);
}

function sameBottom(colors: string[], live: string[], from?: number | null): boolean {
  if (from === undefined || from === null) return colors.join("\n") === live.join("\n");
  return colors.length === live.length && uncounted(colors, from) === uncounted(live, from);
}

/** How many rows from the bottom Claude's input box starts (its top rule), or null without a whole box. */
export function claudeBoxRows(screen: string): number | null {
  const plain = screenLines(screen).split("\n");
  let end = plain.length - 1;
  while (end >= 0 && !isRule(plain[end]!)) end--;
  if (end < 0) return null;
  const width = displayWidth(plain[end]!.trim());
  let start = end - 1;
  while (start >= 0 && !(isRule(plain[start]!) && !/^\s/.test(plain[start]!) && displayWidth(plain[start]!.trim()) >= width)) start--;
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
