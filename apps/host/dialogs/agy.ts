import type { DialogReader } from "./registry.ts";
import { startScreenMetadata, stripAgyFooterSuffixes } from "../agents/common/start-screen.ts";
import {
  CARD_BODY_MAX,
  KEY,
  PROMPT_LINE_RE,
  SELECTED_RE,
  SOLID_RULE_RE,
  cleanLine,
  findLastIndex,
  finishPrompt,
  isDivider,
  joinWrapped,
  keySteps,
  navigationKeys,
  own,
  screenWidth,
  toggleMultiSelectKeys,
  wrapped,
  type ParsedPrompt,
  type PromptDraft,
} from "./shared.ts";
import { folderTrustPrompt, trustRows } from "./trust.ts";

/**
 * Antigravity CLI's (`agy`) `ask_question` TUI (`third_party/jetski/cli/model/ask_question.go`):
 *
 *   Question
 *   ────────────────────────────────────────
 *
 *   Question 1/2: Which test runner should we use?
 *
 *   ▸ 1. (Recommended) Bun test
 *     2. Vitest
 *     3. Write-in...
 *
 *   ↑/↓ Navigate · → Next · enter Submit · esc Skip
 *
 * Antigravity 1.5.6 names Enter `Select` on a single question asked alone (`↑/↓ Navigate · enter Select · esc Skip`).
 * Multi-select questions prefix each choice with `[x] ` or `[ ] ` (never the `Write-in...` row)
 * and add `space Toggle` to the hint bar. Questions revisited with `← Back` after a single-choice
 * answer prefix the chosen row with `✓ `.
 */
export const AGY_ASK_HINT_RE = /↑\/↓\s+Navigate\b[\s\S]*?\benter\s+(?:Submit(?:\s+All)?|Select|Write-in)\b[\s\S]*?\besc\s+Skip\b/i;

/**
 * Antigravity CLI's (`agy`) tool/command approval dialog:
 *
 *   Command
 *   ────────────────────────────────────────
 *
 *   Requesting permission for:
 *      touch am-short.flag
 *
 *   Run this command?
 *   > 1. Yes, run command
 *     2. Yes, and always allow in this conversation for commands that start with 'touch'
 *     3. Yes, and always allow for commands that start with 'touch' (Persist to settings.json)
 *     4. No, cancel
 *
 *     ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
 *   esc to cancel                                              Gemini 4 Neon · xhigh
 *
 * On narrow panes (47 cols), `ctrl+g edit/expand command` can clip to `ctrl+g edit/expand`.
 */
export const AGY_APPROVAL_HINT_RE = /↑\/↓\s+Navigate\b[\s\S]*?(?:\btab\s+Amend\b|\bctrl\+g\s+edit\/expand\b|\benter\s+(?:Confirm|Select)\b|\bf\s+full\s+diff\b)/i;
// 1.5.19: a file creation or edit names `f full diff`; once the conversation holds an artifact, a command adds `ctrl+r Review`
const AGY_APPROVAL_HINT_WHOLE_RE = /^↑\/↓\s+Navigate(?:\s*·\s*(?:tab\s+Amend|ctrl\+g\s+edit\/expand(?:\s+command)?|enter\s+(?:Confirm|Select)|f\s+full\s+diff|ctrl\+r\s+Review))+$/i;
/** The tip a 1.5.19 file edit prints above its question: Antigravity's own key, not part of what is asked about. */
const AGY_EDIT_TIP_RE = /^shift\+tab to auto-approve file edits$/u;
const AGY_APPROVAL_COMMAND_HINT_RE = /\btab\s+Amend\b|\bctrl\+g\s+edit\/expand\b/i;

const AGY_HIDDEN_LINES_RE = /^⋯\s*\(\d+\s+lines?\s+hidden\)$/u;
const AGY_REQUESTING_RE = /^Requesting permission for:$/u;

const AGY_WRITE_IN_HINT_RE = /\benter\s+Submit(?:\s+All)?\s*·\s*esc\s+Back\b/i;
const AGY_FOOTER_RE = /^(?:esc to cancel {2,}| {20,})(?:[a-z][\w-]* · )?[\p{L}\p{N}][\p{L}\p{N} ._()+/-]* · [a-z-]+ *$/u;
const AGY_SHELL_PROMPT_RE = /^(?:\([^)\s]+\)\s+)*(?:[\w.-]+@[\w.-]+:[^\s]*\s*[$#%](?:\s|$)|[\w.-]+@[\w.-]+\s+[^\s]+\s+[$#%](?:\s|$)|(?:PS\s+)?[A-Za-z]:\\[^>]*>(?:\s|$))/u;
const AGY_TRANSCRIPT_ROW_RE = /^[✦●•■⎿](?:\s|$)/u;
const AGY_DIAGNOSTIC_ROW_RE = /^(?:error|fatal|panic|warning|traceback|exception|zsh|bash|sh):/i;
// Require at least two separated status segments (e.g. "model · mode · ctx") or a separated
// segment paired with a percentage metric, so two-word shell output like "main · dirty" fails closed.
const AGY_STATUS_SEP_RE = /\S [·|│•] \S/u;
const AGY_STATUS_TWO_SEPS_RE = /\S [·|│•] \S.* [·|│•] \S/u;
const AGY_STATUS_PERCENT_RE = /\b\d+(?:\.\d+)?%/u;
const AGY_HINDSIGHT_STATUS_RE = /^Hindsight(?: · [\w.:/-]+)?$/u;

function isNativeAgyFooter(raw: string): boolean {
  const row = stripAgyFooterSuffixes(Bun.stripANSI(raw));
  return /^esc to cancel *$/.test(row)
    || (AGY_FOOTER_RE.test(row) && startScreenMetadata("agy-transcript", row).model !== null);
}

/**
 * A user-configured `statusLine` command (`settings.json`) replaces (or stacks below) Antigravity's
 * built-in footer at the left margin. Keep this check fail-closed so indented shell output, shell
 * prompts after `agy` exited, transcript rows, dividers, and stray prose/errors still reject stale dialogs.
 */
export function isCustomAgyStatusRow(raw: string): boolean {
  const row = Bun.stripANSI(raw);
  if (/^(?: {2,}|\t)/.test(row)) return false;
  const trimmed = cleanLine(row);
  if (!trimmed || isDivider(row) || PROMPT_LINE_RE.test(trimmed) || AGY_SHELL_PROMPT_RE.test(trimmed) || AGY_TRANSCRIPT_ROW_RE.test(trimmed) || AGY_DIAGNOSTIC_ROW_RE.test(trimmed)) {
    return false;
  }
  return AGY_STATUS_TWO_SEPS_RE.test(trimmed)
    || (AGY_STATUS_SEP_RE.test(trimmed) && AGY_STATUS_PERCENT_RE.test(trimmed))
    || AGY_HINDSIGHT_STATUS_RE.test(trimmed);
}

/**
 * Under a live dialog's key hint, Antigravity draws at most its built-in status row, a custom
 * `statusLine` command row, or the built-in row stacked above a custom row (`stack_with_default: true`).
 * Anything else under the hint is later output (such as a shell prompt after Antigravity exited):
 * the dialog above is then stale, and its keys would go to whatever owns the pane now.
 */
function agyTailEndsScreen(below: string[]): boolean {
  if (below.length === 0) return true;
  if (below.length === 1) return isNativeAgyFooter(below[0]!) || isCustomAgyStatusRow(below[0]!);
  if (below.length === 2) return isNativeAgyFooter(below[0]!) && isCustomAgyStatusRow(below[1]!);
  return false;
}

function agyHintEndsScreen(lines: string[], hintIndex: number, hint: RegExp, rows?: number): boolean {
  // a narrow pane wraps the hint: its rows are the fewest from hintIndex on that hold all of it
  const span = rows ?? [1, 2, 3].find((count) => hint.test(lines.slice(hintIndex, hintIndex + count).join(" "))) ?? 1;
  const below = lines.slice(hintIndex + span).filter((line) => cleanLine(line) !== "");
  return agyTailEndsScreen(below);
}
const AGY_QUESTION_RE = /^Question\s+(\d+)\/(\d+):\s*(.+)$/;
const AGY_ROW_RE = /^\s*([▸❯›>])?\s*(\d+)\.\s+(.+)$/;
const AGY_WRITE_IN = "Write-in...";

/**
 * Whether `agy`'s inline `Write-in...` text input owns the keyboard (`Your answer:` over
 * `enter Submit · esc Back`). While open, arrows and Enter go to that text input rather than
 * the option rows, so no fallback menu card may guess keys into it.
 */
export function agyWriteInWaits(screen: string): boolean {
  return agyWriteInEditor(screen) !== null;
}

/** Antigravity's status row under its input box: its hint at the left, or the model alone at the right with a panel open */
const AGY_STATUS_ROW_RE = /^(?:\? for shortcuts|esc to cancel)\b|^(?:[a-z][\w-]* · )?[\p{L}\p{N}][\p{L}\p{N} ._()+/-]* · [a-z-]+$/u;

function isNativeAgyBoxStatus(raw: string): boolean {
  return AGY_STATUS_ROW_RE.test(stripAgyFooterSuffixes(cleanLine(raw)));
}

/**
 * Why an Antigravity pane that reads blocked shows no dialog a reader knows yet. Antigravity tells its own question
 * blocked (OSC 7501), so herdr can say so while the screen still ends with its input box (`box`: `>` between two rules,
 * only its task tray and status row under it), its last reply's numbered rows above, or with a frame of the dialog
 * that holds its rows and key hint but not yet the question `parseAgyQuestion` reads (`ask`). A generic card would
 * answer either with keys that are not the question's; `ask` may also be a question no frame of which is read whole.
 */
export function agyCardPending(screen: string): "box" | "ask" | null {
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  const hintIndex = findLastIndex(lines, (_, index) => AGY_ASK_HINT_RE.test(wrapped(lines, index)));
  if (hintIndex >= 0 && agyHintEndsScreen(lines, hintIndex, AGY_ASK_HINT_RE)) return "ask";
  const box = findLastIndex(lines, (line, index) => /^>(?:\s|$)/.test(line.trim()) && SOLID_RULE_RE.test(cleanLine(lines[index - 1] ?? "")));
  const bottom = box < 0 ? -1 : lines.findIndex((line, index) => index > box && SOLID_RULE_RE.test(cleanLine(line)));
  if (bottom < 0) return null;
  const rawUnder = lines.slice(bottom + 1).filter((line) => cleanLine(line) !== "");
  if (rawUnder.length === 0) return null;
  const isTrayLine = (line: string): boolean => {
    const clean = cleanLine(line);
    return SOLID_RULE_RE.test(clean) || clean.startsWith("● ");
  };
  const last = rawUnder.at(-1)!;
  if ((isNativeAgyBoxStatus(last) || isCustomAgyStatusRow(last)) && rawUnder.slice(0, -1).every(isTrayLine)) return "box";
  if (rawUnder.length >= 2 && isNativeAgyBoxStatus(rawUnder.at(-2)!) && isCustomAgyStatusRow(last) && rawUnder.slice(0, -2).every(isTrayLine)) return "box";
  return null;
}

/**
 * The open `Write-in...` editor: its `Your answer:` label (the nearest above the hint, however many rows a long answer
 * wraps onto) and its input rows, with the first row's `> ` taken off. Antigravity 1.5.19 marks no row: the field is
 * empty rows, or the answer indented two spaces on every row it wraps onto, and that indent is taken off instead.
 * An answer of 1.5.19's that starts with `>` looks like 1.5.6's mark, so such a field has both readings.
 */
function agyWriteInEditor(screen: string): { lines: string[]; answerIndex: number; readings: string[][] } | null {
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  const shown = lines.map(cleanLine).filter(Boolean);
  if (!shown.slice(-6).some((_, at, tail) => AGY_WRITE_IN_HINT_RE.test(tail.slice(at, at + 3).join(" ")))) return null;
  const hintIndex = findLastIndex(lines, (_, index) => AGY_WRITE_IN_HINT_RE.test(wrapped(lines, index)));
  if (hintIndex < 0 || !agyHintEndsScreen(lines, hintIndex, AGY_WRITE_IN_HINT_RE)) return null;
  const answerIndex = findLastIndex(lines.slice(0, hintIndex), (line) => cleanLine(line) === "Your answer:");
  if (answerIndex < 0) return null;
  const rows = lines.slice(answerIndex + 1, hintIndex);
  while (rows.at(-1)?.match(/^ *$/)) rows.pop();
  const readings: string[][] = [];
  if (rows[0] !== undefined && /^\s*>/.test(rows[0])) readings.push([rows[0].replace(/^\s*> ?/, ""), ...rows.slice(1)]);
  if (rows.every((row) => /^ {2}\S/.test(row))) readings.push(rows.map((row) => row.slice(2)));
  if (readings.length === 0) return null;
  // The last row can be padded with spaces. A row that wraps still carries its trailing text.
  for (const reading of readings) if (reading.length) reading[reading.length - 1] = reading.at(-1)!.replace(/ +$/, "");
  return { lines, answerIndex, readings };
}

/** The text a write-in types: Antigravity's one-line field takes each line break as a space (customSteps). */
const agyTypedWriteIn = (text: string): string => text.replace(/\s*\r?\n\s*/g, " ").trim();

export function agyCustomEditorMatches(screen: string, expected: ParsedPrompt, checked: ReadonlySet<number>, answer: string, partial = false): boolean {
  if (expected.responder !== "agy-question" || expected.customMenuIndex === null) return false;
  const editor = agyWriteInEditor(screen);
  if (!editor) return false;
  const draft = agyTypedWriteIn(answer);
  // A soft wrap can split a word or hide one separating space; whitespace within a row is still exact.
  const reads = (rows: string[]): boolean => {
    let positions = new Set([0]);
    for (const [index, row] of rows.entries()) {
      const next = new Set<number>();
      for (const at of positions) {
        if (draft.startsWith(row, at)) next.add(at + row.length);
        if (index > 0 && draft[at] === " " && draft.startsWith(row, at + 1)) next.add(at + 1 + row.length);
      }
      if (next.size === 0) return false;
      positions = next;
    }
    return partial || positions.has(draft.length);
  };
  if (!editor.readings.some(reads)) return false;
  const { lines, answerIndex } = editor;
  const syntheticHint = [
    "↑/↓ Navigate",
    ...(expected.can_step_back ? ["← Back"] : []),
    ...(expected.can_step_next ? ["→ Next"] : []),
    ...(expected.multi_select ? ["space Toggle"] : []),
    "enter Write-in",
    "esc Skip",
  ].join(" · ");
  const restored = [...lines.slice(0, answerIndex), syntheticHint].join("\n");
  const parsed = parseAgyQuestion(restored);
  return agySameQuestion(parsed, expected)
    && parsed.selectedIndex === expected.customMenuIndex
    && parsed.checkedOptionIndices.length === checked.size
    && parsed.checkedOptionIndices.every((index) => checked.has(index));
}

export function parseAgyQuestion(screen: string): ParsedPrompt | null {
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  const shown = lines.map(cleanLine).filter(Boolean);
  if (!shown.slice(-6).some((_, at, tail) => AGY_ASK_HINT_RE.test(tail.slice(at, at + 3).join(" ")))) return null;
  const hintIndex = findLastIndex(lines, (_, index) => AGY_ASK_HINT_RE.test(wrapped(lines, index)));
  if (hintIndex < 0 || !agyHintEndsScreen(lines, hintIndex, AGY_ASK_HINT_RE)) return null;

  let headerIndex = -1;
  for (let index = hintIndex - 1; index >= Math.max(0, hintIndex - 64); index -= 1) {
    if (cleanLine(lines[index]!) === "Question" && SOLID_RULE_RE.test(cleanLine(lines[index + 1] ?? ""))) {
      headerIndex = index;
      break;
    }
  }
  if (headerIndex < 0) return null;

  let questionStart = headerIndex + 2;
  while (questionStart < hintIndex && !cleanLine(lines[questionStart]!)) questionStart += 1;
  const headerMatch = cleanLine(lines[questionStart] ?? "").match(AGY_QUESTION_RE);
  if (!headerMatch) return null;
  const n = Number.parseInt(headerMatch[1]!, 10);
  const total = Number.parseInt(headerMatch[2]!, 10);
  if (!Number.isInteger(n) || !Number.isInteger(total) || n < 1 || total < n) return null;

  let questionEnd = questionStart + 1;
  while (questionEnd < hintIndex) {
    const raw = Bun.stripANSI(lines[questionEnd]!);
    const line = cleanLine(raw);
    if (!line || isDivider(raw) || AGY_ROW_RE.test(raw)) break;
    questionEnd += 1;
  }
  const width = screenWidth(lines);
  const question = joinWrapped(lines.slice(questionStart, questionEnd), width, /^Question\s+\d+\/\d+:\s*/);
  if (!question) return null;

  let optionsStart = questionEnd;
  while (optionsStart < hintIndex && !cleanLine(lines[optionsStart]!)) optionsStart += 1;
  const rows: { selected: boolean; box: boolean; checked: boolean; answered: boolean; rawLines: string[] }[] = [];
  let optionsEnd = optionsStart;
  for (; optionsEnd < hintIndex; optionsEnd += 1) {
    const raw = Bun.stripANSI(lines[optionsEnd]!);
    const clean = cleanLine(raw);
    if (!clean) break;
    if (isDivider(raw)) return null;
    const match = raw.match(AGY_ROW_RE);
    if (match) {
      if (Number.parseInt(match[2]!, 10) !== rows.length + 1) return null;
      const rest = match[3]!.trim();
      const boxMatch = rest.match(/^\[([xX ])\]\s+(.*)$/);
      const checkMatch = boxMatch ? null : rest.match(/^✓\s+(.*)$/);
      const text = (boxMatch?.[2] ?? checkMatch?.[1] ?? rest).trim();
      if (!text) return null;
      rows.push({
        selected: Boolean(match[1]),
        box: Boolean(boxMatch),
        checked: boxMatch?.[1]?.toLowerCase() === "x",
        answered: Boolean(checkMatch),
        rawLines: [text],
      });
      continue;
    }
    if (rows.length === 0) return null;
    rows.at(-1)!.rawLines.push(clean);
  }
  if (lines.slice(optionsEnd, hintIndex).some((line) => cleanLine(line) !== "")) return null;

  const namedRows = rows.map((row) => ({ ...row, label: joinWrapped(row.rawLines, width) }));
  if (namedRows.length < 2 || namedRows.some((row) => !row.label) || namedRows.filter((row) => row.selected).length !== 1) return null;
  const writeIn = namedRows.at(-1)!;
  if (writeIn.label !== AGY_WRITE_IN || writeIn.box || writeIn.answered) return null;
  const choices = namedRows.slice(0, -1);
  const hint = wrapped(lines, hintIndex);
  const multi = choices.every((row) => row.box);
  if (!multi && choices.some((row) => row.box)) return null;
  if (multi !== /\bspace\s+Toggle\b/i.test(hint)) return null;

  const selectedIndex = namedRows.findIndex((row) => row.selected);
  const checked = choices.flatMap((row, index) => row.checked ? [index] : []);
  const answeredIndex = !multi ? choices.findIndex((row) => row.answered) : -1;
  const at = n - 1;
  const back = total > 1 && at > 0 && /←\s+Back\b/i.test(hint);
  const next = total > 1 && at < total - 1 && /→\s+Next\b/i.test(hint);
  const navigates = back || next;
  const title = total > 1 ? own("Question {n} of {total}", { n: String(n), total: String(total) }) : own("Question");

  const draft: PromptDraft = {
    kind: "question",
    title,
    question,
    body: null,
    options: choices.map((row) => ({ label: row.label, description: null })),
    multi_select: multi,
    ...(multi ? { checks_with_text: true as const } : {}),
    custom_option_index: choices.length,
    ...(answeredIndex >= 0 ? { default_option_index: answeredIndex } : {}),
    ...(checked.length > 0 ? { default_option_indices: checked } : {}),
    ...(back ? { can_step_back: true } : {}),
    ...(next ? { can_step_next: true } : {}),
  };
  const internal: Parameters<typeof finishPrompt>[2] = {
    ...(navigates ? { nativeSteps: { identity: `agy:${total}`, index: at, count: total, next: KEY.right, previous: KEY.left } } : {}),
    responder: "agy-question",
    menuLabels: namedRows.map((row) => row.label),
    selectedIndex,
    checkedOptionIndices: checked,
    customMenuIndex: choices.length,
    rejectWithEscapeIndex: null,
    customSteps: (text: string, picked?: number[]) => {
      const normalized = agyTypedWriteIn(text);
      const { keys, cursor } = multi && picked !== undefined
        ? toggleMultiSelectKeys(choices.length, selectedIndex, checked, picked)
        : { keys: [], cursor: selectedIndex };
      keys.push(...navigationKeys(choices.length - cursor), KEY.enter);
      return [
        ...keySteps(keys),
        { text: normalized },
        ...keySteps([KEY.enter]),
      ];
    },
    ...(multi ? {
      multiSteps: (picked: number[]) => {
        const { keys, cursor } = toggleMultiSelectKeys(choices.length, selectedIndex, checked, picked);
        // Enter on Write-in... opens the inline text input instead of submitting the checked choices.
        if (cursor === choices.length) keys.push(KEY.up);
        return keySteps([...keys, KEY.enter]);
      },
    } : {}),
  };
  const hashed = { can_step_back: undefined, can_step_next: undefined, default_option_index: undefined };
  const parsed = finishPrompt("agy", draft, internal, hashed);
  questionIds.set(parsed, finishPrompt("agy", draft, internal, { ...hashed, default_option_indices: undefined }).id);
  return parsed;
}

const questionIds = new WeakMap<ParsedPrompt, string>();

export function agySameQuestion(shown: ParsedPrompt | null | undefined, expected: ParsedPrompt): shown is ParsedPrompt {
  const id = shown ? questionIds.get(shown) : undefined;
  return id !== undefined && id === questionIds.get(expected);
}

interface ParsedAgyApproval {
  readonly title: string;
  readonly question: string;
  readonly body: string;
  readonly labels: string[];
  readonly selectedIndex: number;
  readonly truncated: boolean;
}

function agyApprovalHintIndex(lines: string[]): number {
  const shown = lines.map(cleanLine).filter(Boolean);
  if (!shown.slice(-6).some((_, at, tail) => AGY_APPROVAL_HINT_RE.test(tail.slice(at, at + 3).join(" ")))) return -1;
  const hintIndex = findLastIndex(lines, (_, index) => AGY_APPROVAL_HINT_RE.test(wrapped(lines, index)));
  if (hintIndex < 0 || AGY_ASK_HINT_RE.test(wrapped(lines, hintIndex))) return -1;
  // Consume the complete wrapped approval hint (1–3 rows) so a split `tab Amend ·` / `ctrl+g edit/expand command`
  // is never rejected as trailing output, while unrelated lines after the hint still fail closed.
  // 1.6.7 begins a new row between two keys and leaves out the dot that stood there.
  const span = [3, 2, 1].find((rows) => {
    const hint = lines.slice(hintIndex, hintIndex + rows).map(cleanLine).filter(Boolean);
    return hintIndex + rows <= lines.length && [" ", " · "].some((between) => AGY_APPROVAL_HINT_WHOLE_RE.test(hint.join(between)));
  });
  if (span === undefined) return -1;
  const below = lines.slice(hintIndex + span).filter((line) => cleanLine(line) !== "");
  return agyTailEndsScreen(below) ? hintIndex : -1;
}

function findAgyApprovalHeader(lines: string[], hintIndex: number): number {
  for (let index = hintIndex - 1; index >= 0; index -= 1) {
    const title = cleanLine(lines[index]!);
    if (!title || title === "Question" || title.length > 64 || /^[>●○▸❯›]/.test(title) || isDivider(lines[index]!)) continue;
    if (SOLID_RULE_RE.test(cleanLine(lines[index + 1] ?? ""))) return index;
  }
  return -1;
}

/**
 * A file approval taller than the pane (a phone-sized pane, a long diff) loses its title and rule off the
 * top, and the title is what the dialog is found by. Its hint (`f full diff`) and its question still name it: the title
 * they imply is put back over the screen, so the same reader finds the dialog and its rows. Only while the file's path,
 * the first row under the rule, still tops the screen: the card then holds what the terminal shows. A dialog cut below
 * its path is one to answer in the terminal (agyApprovalLeftToTerminal).
 */
const AGY_FILE_QUESTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Allow creation of this file\?$/u, "Create file"],
  [/^Accept this file edit\?$/u, "Pending edit"],
];
const AGY_FILE_PATH_RE = /^(?:\/|~\/|[A-Za-z]:[\\/])\S/u;
function agyCutFileDialog(lines: string[]): { title: string; whole: boolean } | null {
  const hintIndex = agyApprovalHintIndex(lines);
  if (hintIndex < 0 || findAgyApprovalHeader(lines, hintIndex) >= 0 || !/\bf\s+full\s+diff\b/i.test(wrapped(lines, hintIndex))) return null;
  for (let index = hintIndex - 1; index >= 0; index -= 1) {
    const title = AGY_FILE_QUESTIONS.find(([question]) => question.test(cleanLine(lines[index]!)))?.[1];
    if (title === undefined) continue;
    const top = lines.slice(0, index).map(cleanLine).find((line) => line !== "") ?? "";
    return { title, whole: AGY_FILE_PATH_RE.test(top) };
  }
  return null;
}
function restoreAgyFileHeader(screen: string): string {
  const cut = agyCutFileDialog(Bun.stripANSI(screen).split(/\r?\n/));
  return cut?.whole ? `${cut.title}\n${"─".repeat(40)}\n${screen}` : screen;
}

function readAgyApproval(shown: string): ParsedAgyApproval | null {
  const screen = restoreAgyFileHeader(shown);
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  const hintIndex = agyApprovalHintIndex(lines);
  if (hintIndex < 0) return null;

  const headerIndex = findAgyApprovalHeader(lines, hintIndex);
  if (headerIndex < 0) return null;
  const title = cleanLine(lines[headerIndex]!);

  let optionsEnd = hintIndex - 1;
  while (optionsEnd > headerIndex + 1 && !cleanLine(lines[optionsEnd]!)) optionsEnd -= 1;
  if (optionsEnd <= headerIndex + 1) return null;

  // Locate the start of the numbered options (`1. ...`) above the hint, allowing wrapped option labels.
  let firstOptionIndex = -1;
  for (let index = optionsEnd; index > headerIndex + 1; index -= 1) {
    const raw = Bun.stripANSI(lines[index]!);
    if (isDivider(raw)) break;
    const match = raw.match(AGY_ROW_RE);
    if (match && Number.parseInt(match[2]!, 10) === 1) {
      firstOptionIndex = index;
      break;
    }
  }
  if (firstOptionIndex < 0) return null;

  const rows: { selected: boolean; rawLines: string[] }[] = [];
  for (let index = firstOptionIndex; index <= optionsEnd; index += 1) {
    const raw = Bun.stripANSI(lines[index]!);
    const clean = cleanLine(raw);
    if (!clean) return null;
    if (isDivider(raw)) return null;
    const match = raw.match(AGY_ROW_RE);
    if (match) {
      if (Number.parseInt(match[2]!, 10) !== rows.length + 1) return null;
      const rest = match[3]!.trim();
      if (!rest || /^\[[xX ]\]\s+/.test(rest)) return null;
      rows.push({ selected: Boolean(match[1]), rawLines: [rest] });
      continue;
    }
    if (rows.length === 0) return null;
    rows.at(-1)!.rawLines.push(clean);
  }

  const width = screenWidth(lines);
  const namedRows = rows.map((row) => ({ ...row, label: joinWrapped(row.rawLines, width) }));
  if (namedRows.length < 2 || namedRows.length > 9 || namedRows.some((row) => !row.label) || namedRows.filter((row) => row.selected).length !== 1) return null;
  if (namedRows.at(-1)!.label === AGY_WRITE_IN) return null;

  let questionIndex = firstOptionIndex - 1;
  while (questionIndex > headerIndex + 1 && !cleanLine(lines[questionIndex]!)) questionIndex -= 1;
  if (questionIndex <= headerIndex + 1) return null;
  const question = cleanLine(lines[questionIndex]!);
  if (!question.endsWith("?")) return null;

  const shownBody = lines.slice(headerIndex + 2, questionIndex).map(cleanLine).filter(Boolean);
  // the edit dialog's tip stands right above its question; the same words inside a command stay in it
  const rawBodyLines = title === "Pending edit" && AGY_EDIT_TIP_RE.test(shownBody.at(-1) ?? "") ? shownBody.slice(0, -1) : shownBody;
  if (rawBodyLines.length === 0) return null;
  // A command's own lines can draw a title over a rule: the header found is then inside the command, and the rows
  // above it (and any fold marker there) would be missing from the card. Only the dialog's one
  // `Requesting permission for:` line directly under the header proves the body is whole.
  const requesting = lines.slice(0, questionIndex).flatMap((line, index) => AGY_REQUESTING_RE.test(cleanLine(line)) ? [index] : []);
  const bodyStart = Math.min(headerIndex, requesting[0] ?? headerIndex);
  const truncated = requesting.length > 1 || (requesting.length === 1 && requesting[0]! < headerIndex)
    || lines.slice(bodyStart, questionIndex).some((line) => AGY_HIDDEN_LINES_RE.test(cleanLine(line)));
  const detailLines = AGY_REQUESTING_RE.test(rawBodyLines[0]!) && rawBodyLines.length > 1 ? rawBodyLines.slice(1) : rawBodyLines;
  const body = detailLines.join("\n");
  return {
    title,
    question,
    body,
    labels: namedRows.map((row) => row.label),
    selectedIndex: namedRows.findIndex((row) => row.selected),
    truncated: truncated || body.length > CARD_BODY_MAX,
  };
}

/**
 * Whether an Antigravity approval dialog is live at the end of the screen: queued chat messages must hold rather than
 * pressing Enter into the approval menu.
 */
export function agyApprovalWaits(shown: string): boolean {
  const lines = Bun.stripANSI(restoreAgyFileHeader(shown)).split(/\r?\n/);
  const hintIndex = agyApprovalHintIndex(lines);
  if (hintIndex < 0) return false;
  return findAgyApprovalHeader(lines, hintIndex) >= 0 || AGY_APPROVAL_COMMAND_HINT_RE.test(wrapped(lines, hintIndex)) || agyCutFileDialog(lines) !== null;
}

/**
 * Whether an Antigravity approval dialog must be answered in the terminal (e.g. a multiline command whose lines
 * Antigravity folded behind `⋯ (N lines hidden)` or a body exceeding `CARD_BODY_MAX`). Neither `agy-approval` nor
 * a generic fallback card answers it, even when a tall command scrolled the dialog's header off the top of the pane.
 */
export function agyApprovalLeftToTerminal(screen: string): boolean {
  const parsed = readAgyApproval(screen);
  if (parsed !== null) return parsed.truncated;
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  if (agyCutFileDialog(lines) !== null) return true;
  const hintIndex = agyApprovalHintIndex(lines);
  if (hintIndex < 0) return false;
  const headerIndex = findAgyApprovalHeader(lines, hintIndex);
  const start = headerIndex >= 0 ? headerIndex + 2 : 0;
  return lines.slice(start, hintIndex).some((line) => AGY_HIDDEN_LINES_RE.test(cleanLine(line)));
}

export function parseAgyApproval(screen: string): ParsedPrompt | null {
  const parsed = readAgyApproval(screen);
  if (parsed === null || parsed.truncated) return null;
  return finishPrompt("agy", {
    kind: "approval",
    title: parsed.title,
    question: parsed.question,
    body: parsed.body,
    options: parsed.labels.map((label) => ({ label, description: null })),
    multi_select: false,
    custom_option_index: null,
  }, {
    responder: "agy-approval",
    menuLabels: parsed.labels,
    selectedIndex: parsed.selectedIndex,
    checkedOptionIndices: [],
    customMenuIndex: null,
    rejectWithEscapeIndex: null,
  });
}

/**
 * Antigravity's folder trust, drawn at start in a folder not yet trusted (1.5.6, 1.5.20):
 *
 *   Accessing workspace:
 *
 *   /home/user/project
 *
 *   Do you trust the contents of this project?
 *
 *   Antigravity CLI requires permission to read, edit, and execute files here.
 *
 *   > Yes, I trust this folder
 *     No, exit
 *
 *     ↑/↓ Navigate · enter Confirm
 *                                                              Gemini 4 Neon · high
 *
 * Its first start draws its color scheme and terms over the same hint: only the folder's header and question make
 * it the trust.
 */
const AGY_TRUST_HINT_RE = /^↑\/↓\s+Navigate\s*·\s*enter\s+Confirm$/i;
const AGY_TRUST_QUESTION_RE = /^Do you trust\b/i;

export function parseAgyTrust(screen: string): ParsedPrompt | null {
  const lines = Bun.stripANSI(screen).split(/\r?\n/);
  const hintIndex = findLastIndex(lines, (line) => /^↑\/↓\s+Navigate\b/i.test(cleanLine(line)));
  // the whole hint, on one row or wrapped onto a second, at a space or inside a word
  const [first, second] = [cleanLine(lines[hintIndex] ?? ""), cleanLine(lines[hintIndex + 1] ?? "")];
  const hintRows = AGY_TRUST_HINT_RE.test(first) ? 1 : [" ", ""].some((glue) => AGY_TRUST_HINT_RE.test(`${first}${glue}${second}`)) ? 2 : 0;
  if (hintIndex < 0 || hintRows === 0 || !agyHintEndsScreen(lines, hintIndex, AGY_TRUST_HINT_RE, hintRows)) return null;
  let end = hintIndex - 1;
  while (end >= 0 && !cleanLine(lines[end]!)) end -= 1;
  let start = end;
  while (start > 0 && cleanLine(lines[start - 1]!)) start -= 1;
  const rows = lines.slice(start, end + 1).map(cleanLine);
  const named = trustRows(rows.map((row) => row.replace(SELECTED_RE, "")));
  const selectedIndex = rows.findIndex((row) => SELECTED_RE.test(row));
  if (named === null || selectedIndex < 0 || rows.filter((row) => SELECTED_RE.test(row)).length !== 1) return null;

  // the question, on as many rows as the pane wraps it onto
  const questionIndex = findLastIndex(lines.slice(0, start), (line) => AGY_TRUST_QUESTION_RE.test(cleanLine(line)));
  let questionEnd = questionIndex;
  while (questionEnd >= 0 && questionEnd + 1 < start && cleanLine(lines[questionEnd + 1]!)) questionEnd += 1;
  const headerIndex = findLastIndex(lines.slice(0, Math.max(0, questionIndex)), (line) => cleanLine(line) === "Accessing workspace:");
  if (questionIndex < 0 || headerIndex < 0 || !cleanLine(lines[questionEnd]!).endsWith("?")) return null;
  // a long path wraps with nothing marking where, so its rows stay rows
  const folder = lines.slice(headerIndex + 1, questionIndex).map(cleanLine).filter(Boolean).join("\n");
  const note = joinWrapped(lines.slice(questionEnd + 1, start), screenWidth(lines));
  if (!folder || !note) return null;
  return folderTrustPrompt("agy", "agy-trust", { folder, note, ...named, selectedIndex });
}

export const readers: readonly DialogReader[] = [{
  id: "agy-question",
  agents: ["agy"],
  priority: 10,
  reread: "none",
  list: "none",
  parse(screen) {
    return parseAgyQuestion(screen);
  },
}, {
  id: "agy-approval",
  agents: ["agy"],
  priority: 10,
  reread: "none",
  list: "none",
  parse(screen) {
    return parseAgyApproval(screen);
  },
}, {
  id: "agy-trust",
  agents: ["agy"],
  priority: 10,
  reread: "before-commit",
  list: "none",
  parse(screen) {
    return parseAgyTrust(screen);
  },
}];
