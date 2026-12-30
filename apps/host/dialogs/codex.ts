import type { DialogReader } from "./registry.ts";
import { type InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import { dialogReader, plainLines, type AnswerStep, KEY, NUMBERED_OPTION_RE, type ParsedPrompt, cleanLine, findLastIndex, finishPrompt, isDivider, joinWrapped, own, keySteps, listNames, listRows, menuRows, navigationKeys, nearestQuestion, normalizeText, parseNumberedRows, screenWidth, sequentialRows, wrapped } from "./shared.ts";
import { stepsPickerInteraction } from "./interaction-plan.ts";

// the last of several questions submits them all
export const CODEX_ASK_HINT_RE = /tab to add notes.*enter to submit (?:answer|all).*esc to interrupt/i;

export const CODEX_ASYNC_ASK_HINT_RE = /(?:enter|return).*submit.*(?:ctrl\s*\+\s*\]|skip)/i;

// "Press enter to continue", and "enter continue · esc skip" under the update menu
export const CODEX_CONTINUE_HINT_RE = /press\s+enter\s+to\s+continue|^\s*enter\s+continue\s*·\s*esc\s+skip\s*$/i;

// Codex 0.156's queue of questions asked with request_user_input_async, above the main
// prompt: collapsed ("? 2 questions · 8s" / "alt+↑ to answer") or open on one question
export const CODEX_QUEUE_HEADER_RE = /^(?:•\s*)?Queued follow-up inputs$/;

const ARROW_KEYS: Readonly<Record<string, string>> = { "↑": "up", "↓": "down", "←": "left", "→": "right" };

/**
 * The key a hint of Codex's queue names, or null for one Ovis does not press: Codex can bind any key there, and what
 * stands in the hint is the terminal's text. Taken: Alt with a letter or digit, and an arrow with Ctrl, Shift or Alt.
 * Never a key alone, Ctrl with a letter, Enter, Esc, or the two keys of a sequence (`^x ↑`).
 * Codex writes ctrl, shift, alt in that order (its key_hint.rs, 0.156 to 0.179): `ctrl+shift+→`, Linux `^shift+→` since
 * 0.167, and on a Mac `⌃⇧→`, before that `ctrl+shift+→` and `⌥+↑`.
 */
export function codexQueueKey(hint: string): string | null {
  const parts = /^(ctrl\+|⌃|\^)?(shift\+|⇧)?(alt\+|⌥\+?)?([a-z0-9↑↓←→])$/u.exec(hint);
  if (!parts) return null;
  const [, ctrl, shift, alt, key] = parts;
  const arrow = ARROW_KEYS[key!];
  if (arrow === undefined) return alt && !ctrl && !shift ? `alt+${key}` : null;
  const held = [ctrl && "ctrl", alt && "alt", shift && "shift"].filter(Boolean);
  return held.length > 0 ? [...held, arrow].join("+") : null;
}

const CODEX_QUEUE_POSITION_RE = /^(\d+) of (\d+)$/;

// request_user_input's hint over several questions: `←/→ to navigate questions` (Codex 0.156 to 0.166)
const CODEX_NAVIGATE_RE = /←\/→ to navigate questions/;

// Codex's `/model` lists, by the footer of the row under the cursor (its keymap's own words): a
// row that only opens the next list takes Enter, a row that picks takes `s` for this session and
// Enter to save the pick as the default (`enter apply` on Ultra)
const CODEX_MODEL_OPEN_HINT_RE = /^enter select\s*·\s*esc back$/i;

const CODEX_MODEL_PICK_HINT_RE = /^enter (?:default|apply)\s*·\s*s session\s*·\s*esc back$/i;

const CODEX_MODEL_TITLE_RE = /^(?:Select Model and Effort|Select Reasoning Level for (\S.*)|Advanced Reasoning)$/;

// the row of a model's levels that opens the advanced ones, by the name Codex gives it
const CODEX_MODEL_MORE_ROW_RE = /^More reasoning(?:…|\.{3})$/;

const CODEX_APPROVAL_HEADER_RE =
  /(?:Would you like to (?:run|make|apply|continue|grant)|Allow Codex to|Approve (?:this )?(?:app )?tool call|Do you trust the contents|Trust this folder\?|Enable full access)/i;

function parseCodexContinueMenu(screen: string): ParsedPrompt | null {
  const lines = plainLines(screen);
  const hintIndex = findLastIndex(lines, (_, index) => CODEX_CONTINUE_HINT_RE.test(wrapped(lines, index)));
  if (hintIndex < 0) return null;
  const rows = menuRows(lines, Math.max(0, hintIndex - 64), hintIndex);
  if (!sequentialRows(rows) || rows.length < 2 || rows.filter((row) => row.selected).length !== 1) return null;
  const body = lines.slice(Math.max(0, rows[0]!.lineIndex - 16), rows[0]!.lineIndex)
    .map(cleanLine).filter((line) => line && !isDivider(line)).join("\n");
  return finishPrompt("codex", {
    kind: "menu", title: "Codex", question: own("Choose how to continue"), body: body || null,
    options: rows.map((row) => ({ label: row.label, description: row.description ?? null })),
    multi_select: false, custom_option_index: null,
  }, {
    responder: "codex-menu", menuLabels: rows.map((row) => row.label),
    selectedIndex: rows.findIndex((row) => row.selected),
  });
}

const QUESTION_PROGRESS = /^Question (\d+)\/(\d+)(?=$| \(\d+ unanswered\)| · )/;
const QUESTION_PAGE = /(?:^| · )page (\d+)\/(\d+)\b/;

function progressRow(lines: string[], before: number): number {
  let progress = -1;
  for (let i = before - 1; i >= Math.max(0, before - 48); i--) {
    const line = cleanLine(lines[i]!);
    // A question can itself quote a progress row. Never let it hide the page indicator.
    const question = QUESTION_PROGRESS.test(line);
    if ((question || line.startsWith("page ")) && QUESTION_PAGE.test(line)) return i;
    if (progress < 0 && question) progress = i;
  }
  return progress;
}

// Codex 0.179 moves the page number to the start of the progress row on narrow screens.
// An editor can show a page too. Its generic fallback keys must stay in Terminal.
export function codexPagedQuestionOpen(screen: string): boolean {
  if (!screen.includes("page ")) return false;
  const lines = plainLines(screen.trimEnd());
  const header = progressRow(lines, lines.length);
  if (header < 0 || !QUESTION_PAGE.test(cleanLine(lines[header]!))) return false;
  const footer = lines.slice(-4).map(cleanLine).join(" ");
  return /to submit (?:answer|all)/i.test(footer) && /(?:to interrupt|to submit (?:answer|all)|to navigate questions|change question)$/i.test(footer);
}

interface PagedChoice { question: string; isOther: boolean }

export function parseCodexQuestion(screen: string, whole?: PagedChoice): ParsedPrompt | null {
  const lines = plainLines(screen.trimEnd());
  if (whole !== undefined && !CODEX_ASK_HINT_RE.test(lines.slice(-3).map(cleanLine).join(" "))) return null;
  const hintIndex = findLastIndex(lines, (_, index) => CODEX_ASK_HINT_RE.test(wrapped(lines, index)));
  return readCodexQuestion(lines, hintIndex, CODEX_NAVIGATE_RE.test(wrapped(lines, hintIndex)), whole);
}

function readCodexQuestion(lines: string[], hintIndex: number, canNavigate: boolean, whole?: PagedChoice): ParsedPrompt | null {
  if (hintIndex < 0) return null;
  const rows = menuRows(lines, Math.max(0, hintIndex - 48), hintIndex);
  if (!sequentialRows(rows) || rows.filter((row) => row.selected).length !== 1) return null;
  const customIndex = rows.findIndex((row) => /^None of the above\b/i.test(row.label));
  if (whole?.isOther === false ? customIndex !== -1 : customIndex !== rows.length - 1 || customIndex < 1) return null;
  const first = rows[0]!.lineIndex;
  const header = progressRow(lines, first);
  const line = cleanLine(lines[header] ?? "");
  const progress = QUESTION_PROGRESS.exec(line);
  const page = QUESTION_PAGE.exec(line);
  const visible = header < 0 ? nearestQuestion(lines, first) : joinWrapped(lines.slice(header + 1, first), screenWidth(lines));
  if (!visible) return null;
  if (page) {
    if (!whole || !/^(?:Question 1\/1\b|page \d+\/\d+ · Q1\/1$)/.test(line)) return null;
    const at = Number(page[1]), count = Number(page[2]);
    const text = normalizeText(whole.question);
    if (count < 2 || at < 1 || at > count || text.length <= visible.length) return null;
    const start = text.indexOf(visible);
    if (start < 0 || start !== text.lastIndexOf(visible)
      || (start === 0) !== (at === 1) || text.endsWith(visible) !== (at === count)) return null;
  } else if (whole !== undefined) return null;
  const question = whole?.question ?? visible;
  const options = rows.slice(0, customIndex < 0 ? rows.length : customIndex).map((row) => {
    const [label, ...description] = row.label.split(/\s{2,}/);
    return { label: label!, description: description.length ? description.join(" ") : null };
  });
  const title = progress && progress[2] !== "1" ? own("Question {n} of {total}", { n: progress[1]!, total: progress[2]! }) : own("Question");
  // several questions, and the hint says ←/→ move between them without answering: the card's Back and Next
  const at = progress ? Number(progress[1]) - 1 : 0;
  const total = progress ? Number(progress[2]) : 1;
  const navigates = canNavigate && total > 1 && at < total;
  return finishPrompt("codex", {
    kind: "question", title, question, body: null, options,
    multi_select: false, custom_option_index: page ? null : options.length,
    ...(navigates ? { can_step_back: at > 0, can_step_next: at < total - 1 } : {}),
  }, {
    ...(navigates ? { nativeSteps: { identity: `codex:${total}`, index: at, count: total, next: KEY.right, previous: KEY.left } } : {}),
    responder: "codex-question", menuLabels: rows.map((row) => row.label),
    selectedIndex: rows.findIndex((row) => row.selected), customMenuIndex: page ? null : customIndex,
  }, { can_step_back: undefined, can_step_next: undefined });
}

// Codex replaces the options footer when Tab opens notes. The menu above the notes
// composer still identifies the question, but the composer itself isn't an option row.
export function parseCodexNotes(screen: string, answer?: string): ParsedPrompt | null {
  const lines = plainLines(screen);
  const end = findLastIndex(lines, (line) => line.trim() !== "");
  const last = cleanLine(lines[end] ?? "");
  const before = cleanLine(lines[end - 1] ?? "");
  const submit = /^enter to submit (?:answer|all)$/i;
  const footer = /^tab or esc to clear notes\s*\|\s*enter to submit (?:answer|all)$/i.test(last) ? end
    : before.toLowerCase() === "tab or esc to clear notes" && submit.test(last) ? end - 1 : -1;
  if (footer < 0) return null;
  const notesRow = findLastIndex(lines.slice(0, footer), (line) => /^\s*›(?: |$)/u.test(line));
  if (notesRow < 0) return null;
  const parsed = readCodexQuestion(lines, notesRow, false);
  if (parsed === null || parsed.selectedIndex !== parsed.customMenuIndex) return null;
  if (answer !== undefined) {
    const prefix = /^([ \t]*)› /u.exec(lines[notesRow] ?? "");
    if (!prefix) return null;
    const indent = " ".repeat(prefix[0].length);
    const rest = lines.slice(notesRow + 1, footer);
    // the notes' field stands between two rules where Codex has no background colour to draw it on: the lower one is no text
    if (isDivider(lines[notesRow - 1] ?? "")) {
      const rule = findLastIndex(rest, (line) => isDivider(line) && !line.startsWith(indent));
      if (rule >= 0 && rest.slice(rule + 1).every((line) => line.trim() === "")) rest.length = rule;
    }
    while (rest.length > 0 && rest.at(-1)?.trimEnd() === "") rest.pop();
    if (!rest.every((line) => line.trimEnd() === "" || line.startsWith(indent))) return null;
    // Don't guess whether a line break is a soft wrap or was typed.
    const visible = [lines[notesRow]?.slice(prefix[0].length) ?? "", ...rest.map((line) => line.slice(indent.length))]
      .map((line) => line.trimEnd()).join("\n");
    if (visible === "Add notes" || visible !== answer) return null;
  }
  return parsed;
}

/**
 * what a person (or Ovis) typed into a queued question's field, read off its rows: the first row from
 * `skip` letters on (its number or inset), then each row under it at the field's column (`indent`), a blank row a blank
 * line; blank rows at its end are the panel's. Null where a row stands elsewhere, or reads as a menu's row (a number and
 * a dot, or the cursor): no guess whether a row Codex wrapped was typed as one line, or is the menu's own, so an answer
 * it wrapped never reads as itself, and is refused, not sent.
 */
export const CODEX_MENU_ROW_LIKE = /^\s*(?:›\s*)?\d+\.\s/u;

function typedRows([first]: [string], below: readonly string[], indent: string, skip = indent.length): string | null {
  const rest = below.map((line) => line.trimEnd());
  while (rest.length > 0 && rest.at(-1) === "") rest.pop();
  if (!rest.every((line) => line === "" || line.startsWith(indent))) return null;
  const lines = rest.map((line) => line.slice(indent.length));
  if (lines.some((line) => CODEX_MENU_ROW_LIKE.test(line))) return null;
  return [first.slice(skip), ...lines].join("\n");
}

/**
 * A question from Codex's queue, open: under the queue header, an optional "1 of 2", the
 * question (wrapped over as many lines as the pane needs), then its options and a last
 * row that takes a typed answer ("Other", or what was typed there). A free-form question
 * has no options, only that answer line ("Type your answer").
 */
/** where an open queued question stands on `lines`: its hint row, its header's, the first row under it, its menu rows */
function asyncLayout(lines: string[], answer?: string) {
  const hintIndex = findLastIndex(lines, (line, index) => CODEX_ASYNC_ASK_HINT_RE.test(wrapped(lines, index))
    && (answer === undefined || /^(?:enter|return)\s+submit\b/i.test(cleanLine(line))));
  if (hintIndex < 0) return null;
  if (answer !== undefined && lines.slice(hintIndex + 1).map(cleanLine).some((line) => line !== ""
    && !/^(?:\S+ (?:skip|main prompt|prev question|next question|queued messages)|option \d+\/\d+)(?:\s|$)/i.test(line))) return null;
  const header = findLastIndex(lines.slice(Math.max(0, hintIndex - 48), hintIndex), (line) => CODEX_QUEUE_HEADER_RE.test(cleanLine(line)));
  const top = header < 0 ? Math.max(0, hintIndex - 48) : Math.max(0, hintIndex - 48) + header + 1;
  return { hintIndex, header, top, rows: menuRows(lines, top, hintIndex) };
}

/**
 * the column an open queued question's field begins in, as drawn (the last row's text after its
 * number; a free-form question's, the question's own column): null where it cannot be told.
 */
export function codexAsyncFieldColumn(screen: string): number | null {
  const lines = plainLines(screen);
  const layout = asyncLayout(lines);
  if (layout === null) return null;
  const last = layout.rows.at(-1);
  if (last !== undefined) {
    // selected or not, the row's number ends at the same column (the cursor stands in spaces otherwise)
    const number = /^(\s*(?:› *)?\d+\. )/u.exec(lines[last.lineIndex] ?? "");
    return number ? Bun.stringWidth(number[1]!) : null;
  }
  if (layout.header < 0) return null;
  const question = lines.slice(layout.top, layout.hintIndex).find((line) => line.trim() !== "");
  return question === undefined ? null : Bun.stringWidth(/^[ \t]*/u.exec(question)![0]);
}

function parseCodexAsyncQuestion(screen: string, answer?: string): ParsedPrompt | null {
  const lines = plainLines(screen);
  const layout = asyncLayout(lines, answer);
  if (layout === null) return null;
  const { hintIndex, header, top, rows } = layout;
  const text = (from: number, to: number) => lines.slice(from, to).map(cleanLine).filter((line) => line && !isDivider(line));
  let position: RegExpMatchArray | null = null;
  const questionLines = (to: number): string[] => {
    const found = text(top, to);
    position = found[0]?.match(CODEX_QUEUE_POSITION_RE) ?? null;
    return position ? found.slice(1) : found;
  };
  let question: string | null;
  let options: InteractivePrompt["options"];
  let menuLabels: string[];
  let selectedIndex: number;
  if (rows.length === 0) {
    // free form: the answer line sits right above the hint
    if (header < 0) return null;
    const answerLine = findLastIndex(lines.slice(0, hintIndex), (line) => Boolean(cleanLine(line)) && !isDivider(line));
    if (answerLine < top) return null;
    // an answer of several lines takes as many rows, its last on the answer line
    const answerStart = answer === undefined ? answerLine : answerLine - (answer.split("\n").length - 1);
    if (answer !== undefined) {
      // The free-form input and the question start in the same column. Remove
      // that inset, not spaces a person may have typed into the field.
      const firstQuestionRow = lines.slice(top, answerStart).find((line) => line.trim() !== "");
      const inset = firstQuestionRow?.match(/^[ \t]*/u)?.[0];
      const first = lines[answerStart]?.trimEnd() ?? "";
      // a rule around the field may be Codex's own or a line typed of the same letters: either way the rows it stands
      // between cannot be told to be all of the answer
      if (inset === undefined || answer === "Type your answer" || answerStart <= top || !first.startsWith(inset)
        || lines.slice(top, hintIndex).some((line) => isDivider(line))
        || typedRows([first], lines.slice(answerStart + 1, answerLine + 1), inset) !== answer) return null;
    }
    question = normalizeText(questionLines(answerStart).join(" ")) || null;
    options = [];
    menuLabels = [];
    selectedIndex = 0;
  } else {
    if (!sequentialRows(rows) || rows.length < 2 || rows.filter((row) => row.selected).length !== 1) return null;
    const lastRow = rows.at(-1)!;
    // an answer of several lines goes on under its first, each line at the column its first begins in
    const typedFirst = /^(\s*› *\d+\. )(.*)$/u.exec(lines[lastRow.lineIndex]?.trimEnd() ?? "");
    if (answer !== undefined && (!lastRow.selected || answer === "Other" || answer === "Other (write an answer)" || !typedFirst
      || typedRows([typedFirst[0]], lines.slice(lastRow.lineIndex + 1, hintIndex), " ".repeat(typedFirst[1]!.length), typedFirst[1]!.length) !== answer)) return null;
    // an old layout without the header must still end in its "Other" row, until an answer is typed there
    if (header < 0 && answer === undefined && !/^Other\b/i.test(rows.at(-1)!.label)) return null;
    // a wrapped option continues on the lines under it: these rows carry no descriptions
    const labels = rows.map((row, index) => normalizeText([row.label, ...text(row.lineIndex + 1, rows[index + 1]?.lineIndex ?? hintIndex)].join(" ")));
    question = header < 0 ? nearestQuestion(lines, rows[0]!.lineIndex) : normalizeText(questionLines(rows[0]!.lineIndex).join(" ")) || null;
    options = labels.slice(0, -1).map((label) => ({ label, description: null }));
    menuLabels = labels;
    selectedIndex = rows.findIndex((row) => row.selected);
  }
  if (!question) return null;
  const at = position as RegExpMatchArray | null;
  // The key back to the main prompt, from the panel's own last rows: an open question stands where the main prompt was,
  // so nothing is drawn below its hints, which a narrow pane wraps between two of them, up to one a row. A hint of two
  // keys, one cut short, or text under them (a reply that shows such a panel has the main prompt there) gives none.
  const footer = text(hintIndex, lines.length).join(" ");
  const back = /\bskip\s+(?:option \d+\/\d+\s+)?(\S+) main prompt(?:\s+\S+(?: \S+)? (?:next question|queued messages))?$/.exec(footer);
  return finishPrompt("codex", {
    kind: "question", title: at ? own("Question {n} of {total}", { n: at[1]!, total: at[2]! }) : own("Question"), question, body: null,
    // Codex keeps working while it asks: the card answers it, never a message typed in the chat
    options, multi_select: false, custom_option_index: options.length, queued: "open",
  }, {
    responder: "codex-async-question", menuLabels, selectedIndex,
    codexCloseKey: back ? codexQueueKey(back[1]!) : null,
    customMenuIndex: menuLabels.length === 0 ? 0 : menuLabels.length - 1,
  });
}

export function codexAsyncAnswerMatches(screen: string, expected: ParsedPrompt, answer: string): boolean {
  return codexAsyncAnswered(screen, answer)?.id === expected.id;
}

/** the queued question on `screen` read with `answer` in its field (its rows are no part of the question) */
export function codexAsyncAnswered(screen: string, answer: string): ParsedPrompt | null {
  return parseCodexAsyncQuestion(screen, answer);
}

/** The dialogs of an approval Codex asks a client on its app server (apps/host/approvals/codex.ts holds them), by kind. */
const CODEX_REQUEST_DIALOGS: readonly [RegExp, string][] = [
  [/^Would you like to run the following command\b/, "command"],
  [/^Would you like to make the following edits\b/, "edit"],
  [/^Would you like to grant\b/, "grant"],
];

/**
 * The command a `Would you like to run the following command?` dialog shows after its `$ `, its lines as the pane
 * wrapped them, or null where it may not show it whole (Codex marks a cut with `…`). Its edit and grant dialogs show
 * no command: null, bound by their kind to a request Ovis holds (apps/host/approvals/hub.ts), and undefined for a dialog of
 * no request.
 */
function codexApproval(header: string, lines: readonly string[]): Pick<ParsedPrompt, "approvalCommand" | "approvalKind"> {
  const kind = CODEX_REQUEST_DIALOGS.find(([pattern]) => pattern.test(header))?.[1];
  if (kind === undefined) return {};
  const start = kind === "command" ? lines.findIndex((line) => line.startsWith("$ ")) : -1;
  if (start < 0) return { approvalCommand: null, approvalKind: kind };
  const shown = lines.slice(start);
  const end = shown.indexOf("");
  const command = (end < 0 ? shown : shown.slice(0, end)).join("\n").slice(2);
  return { approvalCommand: command.includes("…") ? null : command, approvalKind: kind };
}

function parseCodexApproval(screen: string): ParsedPrompt | null {
  const lines = plainLines(screen);
  const headerIndex = findLastIndex(lines, (line) => CODEX_APPROVAL_HEADER_RE.test(line) && !NUMBERED_OPTION_RE.test(line));
  if (headerIndex < 0) return null;
  const rows = parseNumberedRows(lines, headerIndex + 1, lines.length);
  if (!sequentialRows(rows) || rows.length < 2 || rows.filter((row) => row.selected).length !== 1) return null;
  // "Trust this folder? Codex can read, …": the question heads the card, its explanation joins the body
  const header = cleanLine(lines[headerIndex]!);
  const split = header.match(/^(.*?\?)\s+(.+)$/);
  const heading = split ? split[1]! : header;
  const between = lines.slice(headerIndex + 1, rows[0]!.lineIndex).map(cleanLine);
  const body = [split?.[2] ?? "", ...between].filter(Boolean).join("\n");
  const approval = codexApproval(header, between);
  const command = approval.approvalCommand?.replaceAll("\n", "") ?? "";
  const labels = rows.map((row, index) => {
    const numbered = NUMBERED_OPTION_RE.exec(lines[row.lineIndex] ?? "");
    if (!numbered?.[3]) return row.label;
    const column = numbered[0].length - numbered[3].length;
    let label = row.label;
    for (const line of lines.slice(row.lineIndex + 1, rows[index + 1]?.lineIndex ?? lines.length)) {
      if (line.search(/\S/) !== column || isDivider(line)) break;
      const continuation = line.trimEnd().slice(column);
      // Codex also wraps inside a word (a path, a file name). Use the shown command to tell a split word from two arguments.
      const quoted = label.split("`");
      const before = quoted.at(-1)?.match(/\S+$/)?.[0] ?? "";
      const after = continuation.split(/[\s`]/, 1)[0] ?? "";
      const joinsWord = quoted.length % 2 === 0 && (continuation.startsWith("`")
        || (before !== "" && after !== "" && command.includes(before + after) && !command.includes(`${before} ${after}`)));
      label += (joinsWord ? "" : " ") + continuation;
    }
    return label;
  });
  return finishPrompt("codex", {
    kind: "approval", title: heading, question: heading, body: body || null,
    options: labels.map((label) => ({ label, description: null })), multi_select: false, custom_option_index: null,
  }, {
    responder: "codex-approval", menuLabels: labels,
    selectedIndex: rows.findIndex((row) => row.selected), checkedOptionIndices: [], customMenuIndex: null,
    rejectWithEscapeIndex: rows.findIndex((row) => /^(?:No|Reject|Cancel|Deny)\b/i.test(row.label)),
    ...approval,
  });
}

/**
 * Codex's `/model` lists, live in 0.160.1 and as its source draws them
 * (tui/src/chatwidget/model_popups.rs, session_model_selection.rs):
 *
 *   Select Model and Effort                      Select Reasoning Level for GPT-6-Astra
 *
 *     1. GPT-6.1-Sol (default)  Latest workhorse…   1. Low                         Fast responses…
 *   › 2. GPT-6-Astra (current)  Frontier intelli… › 2. Medium (default) (current)  Balances speed…
 *     …                                             5. More reasoning…             Max and Ultra…
 *
 *     enter select · esc back                       enter default · s session · esc back
 *
 * and, behind "More reasoning…", `Advanced Reasoning` over `⚠ Consumes usage limits faster` with
 * Max and Ultra. herdr never reports the pane blocked while one waits (working, done), so the
 * card can only come from the screen.
 *
 * The footer is the row's own, not the list's. Under `enter select` Enter only opens the next
 * list. Under `enter default · s session` (`enter apply` on Ultra) the row picks: `s` for this
 * session, Enter to save the pick as the default for every new one. A model with a single
 * reasoning level picks from the first list already. So which key a row takes is only known
 * with the cursor on it.
 *
 * Enter is sent in one list only, the list of models, where a row opens that model's levels.
 * In a list of levels the row that opens a list ("More reasoning…") stands beside rows whose
 * Enter saves a default, and the look before a key and the key are two herdr calls: a key
 * pressed in the terminal between them would put an Enter meant for that row on a level. So
 * that row is not offered, and no row of those lists is answered with Enter: open the advanced
 * list in the terminal, then its levels can be picked from the card with `s`. The same gap
 * is left in the list of models, where it matters only
 * beside a model with a single level (issue #469 records it for every card).
 *
 * The list is known by its title, since `enter select · esc back` is the footer of every list
 * Codex draws. `Select Model`, the list of quick presets some accounts get first, was not
 * available to look at and gets no card. A pane too narrow for what a row says draws the names
 * alone, or wraps it under itself (the advanced list at 46 columns). The advanced list does not
 * name its model: two models' advanced lists read the same.
 */
const CODEX_MODEL_ROW_RE = /^\s*([❯›>])?\s*(\d+)\.\s+(\S.*)$/;

/** lines Codex puts under a list's title, at most: what the list is for, a warning */
const CODEX_MODEL_NOTE_LINES = 2;

const CODEX_MODEL_TAIL_LINES = 30;

// Key names a list hint can display, including remapped keys. Restrict the key field so
// ordinary words before a real footer cannot become a fictitious key name after joining lines.
// A chord's parts are joined by `+` in a footer (`alt+x`, Codex 0.167) and by `-` in its keymap and config (`ctrl-g`).
const CODEX_LIST_KEY_HINT = String.raw`(?:(?:ctrl|alt|shift|cmd|super)[+-])*(?:enter|return|tab|space|esc|escape|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right|f\d{1,2}|[a-z0-9])`;

const CODEX_MODEL_GUARD_HINT_RE = new RegExp(`^${CODEX_LIST_KEY_HINT}(?:select|default|apply|confirm)·(?:ssession·)?${CODEX_LIST_KEY_HINT}back$`, "i");

/**
 * A Codex model list's title and the lines under it, from the block of lines right above the
 * rows (blank lines stand between the two). The title is looked for in that block alone: another
 * list's header under an older title is another list. A pane too narrow for the levels' title
 * wraps the model's name under it, and the two are read as one. Lines over the title are the
 * conversation's.
 */
function codexModelHeader(lines: string[], first: number, allowPresets = false): { title: string; model: string | undefined; notes: string[] } | null {
  let end = first - 1;
  while (end >= 0 && !cleanLine(lines[end]!)) end -= 1;
  let start = end;
  while (start > 0 && cleanLine(lines[start - 1]!)) start -= 1;
  const block = end < 0 ? [] : lines.slice(start, end + 1).map(cleanLine);
  const at = findLastIndex(block, (line) => /^(?:Select\b|Advanced Reasoning$)/.test(line));
  if (at < 0) return null;
  // the levels' title runs on to the end of the block when it wrapped; the others are one line
  const whole = /^Select Reasoning Level for(?: \S.*)?$/.test(block[at]!) ? block.slice(at).join(" ") : block[at]!;
  const match = CODEX_MODEL_TITLE_RE.exec(whole);
  const notes = whole === block[at] ? block.slice(at + 1) : [];
  return (match || (allowPresets && whole === "Select Model")) && notes.length <= CODEX_MODEL_NOTE_LINES ? { title: whole, model: match?.[1], notes } : null;
}

function codexModelRowKey(footer: string): AnswerStep | null {
  if (CODEX_MODEL_PICK_HINT_RE.test(footer)) return { text: "s" };
  return CODEX_MODEL_OPEN_HINT_RE.test(footer) ? { keys: [KEY.enter] } : null;
}

/**
 * Whether a Codex model list holds the end of the screen, read or not: by the footer of a row
 * that picks, or by a model title over rows and a footer cut beyond the reader's limit. Such a
 * list gets no fallback card while herdr happens to report the pane blocked: that card offers
 * Enter, and Enter under a footer that offers `s` saves the row as the default for every new
 * session.
 */
export function codexModelListWaits(screen: string): boolean {
  const lines = plainLines(screen, true);
  const shown = lines.map((line, index) => ({ text: cleanLine(line), index }))
    .filter(({ text }) => text && !isDivider(text)).slice(-CODEX_MODEL_TAIL_LINES);
  for (let start = 0; start < shown.length; start += 1) {
    // Join a footer split inside words by a very narrow pane. Anything printed after it
    // prevents the match, so an old title/footer in the transcript cannot hide a new prompt.
    const footer = shown.slice(start).map(({ text }) => text).join("").replace(/\s+/g, "");
    if (/^enter(?:default|apply)·ssession·escback$/i.test(footer)) return true;
    if (!CODEX_MODEL_GUARD_HINT_RE.test(footer)) continue;
    const { rows, first, last } = listRows(lines, shown[start]!.index, CODEX_MODEL_ROW_RE, null);
    const intervening = lines.slice(last + 1, shown[start]!.index).some((line) => cleanLine(line) && !isDivider(cleanLine(line)));
    if (rows.length > 0 && !intervening && codexModelHeader(lines, first, true) !== null) return true;
  }
  return false;
}

// One key as a footer of Codex's names it (CODEX_LIST_KEY_HINT), the arrows it draws as signs, the paging keys' short
// names, `?`, or a Ctrl chord in caret form (`^c`); several keys that do one thing are joined by a slash (`←/→`).
const CODEX_FOOTER_KEY = String.raw`(?:${CODEX_LIST_KEY_HINT}|[←→↑↓⏎↵?]|pgup|pgdn|\^[a-z])`;
const CODEX_FOOTER_KEYS = String.raw`${CODEX_FOOTER_KEY}(?:/${CODEX_FOOTER_KEY})*`;
// what stands between a footer's items: ` · `, a run of spaces (the agents view, /resume), or 0.162's ` or `
const CODEX_FOOTER_GAP = String.raw`(?:\s+·\s+|\s{2,}|\s+or\s+)`;
/**
 * The item of a footer that names the key leaving the screen, whole: `esc back`, `esc cancel`, `esc exit`,
 * `esc save/close`, `q close`, `^c exit`, 0.162's `esc to go back`. `? / esc close`, under the composer while its
 * shortcuts are shown, is not one: that key is no item's start there, and the composer still takes what is typed.
 */
const CODEX_FOOTER_LEAVES_RE = new RegExp(
  `(?:^|${CODEX_FOOTER_GAP})(?:press\\s+)?${CODEX_FOOTER_KEYS}\\s+(?:to\\s+)?(?:go\\s+)?(?:back|cancel|close|exit|dismiss|quit|save/close)(?=$|${CODEX_FOOTER_GAP})`, "i");
/** How a footer's row begins: a key and what it does, or what to type (`Type to find`). A status line begins with its model. */
const CODEX_FOOTER_STARTS_RE = new RegExp(`^(?:(?:press\\s+)?${CODEX_FOOTER_KEYS}\\s+\\S|type to\\b)`, "i");
/** Codex's search through the prompts sent before (Ctrl+R): its field is the screen's last row, with no footer. */
const CODEX_HISTORY_SEARCH_RE = /^(?:reverse|forward)-i-search:/;
/**
 * /keymap waiting for the key a shortcut is remapped to: `Press the new key now. Esc cancels.` ends the screen, a
 * sentence where every other screen has a footer. The Enter after a paste would be taken as the new key.
 */
const CODEX_KEY_CAPTURE_RE = /(?:^|\s)esc cancels\.$/i;
/**
 * The transcript's prompt browser: Esc in the transcript pager, which Ctrl+T opens with `[tui] fullscreen_transcript =
 * false` (by default Ctrl+T leaves the composer). Its footer is the screen's last row and begins with a word, not a
 * key, and Codex shortens it to one row as the pane narrows (0.167.0 to 0.167.2): `Browsing transcript · ↑↓/jk scroll ·
 * ←→/hl prompts · ^t details · ↵ rewind · esc back` at 90 columns, `Browsing · ↑↓/jk ←→/hl · ↵ rewind · esc` at 50,
 * `Browsing · esc back` at 30 and `Browsing · esc` at 20. There h, j, k and l move through the prompts, and Enter
 * rewinds the conversation to the one picked.
 */
const CODEX_TRANSCRIPT_RE = /^Browsing(?: transcript)? · (?:.+ · )?esc(?: back)?$/;
/**
 * Narrower, the label alone: Codex keeps the first of those forms that fits its footer, the pane less two columns, and
 * from 15 columns down only `Browsing` does (under 10 nothing does, and no footer is drawn).
 */
const CODEX_TRANSCRIPT_LABEL_COLUMNS = 15;

export const CODEX_OWN_SCREEN_MESSAGE = "Codex has one of its own screens open in the terminal; close it there, then send";

/**
 * `Archive this session?`, which ctrl+c asks in a side chat (0.179.0): a list that floats over the conversation, whose
 * rows may go on to its left and right, with the side chat's empty box still drawn below it. Codex takes the box's hints
 * away meanwhile. A list that an answer quotes has them under it, or a box with a text in it or of the main chat.
 */
function archiveListOpen(rows: string[]): boolean {
  const place = (row: string, text: string) => { const at = row.indexOf(text); return at < 0 ? -1 : Bun.stringWidth(row.slice(0, at)); };
  const title = findLastIndex(rows, (row) => row.includes("Archive this session?"));
  if (title < 0) return false;
  const left = place(rows[title]!, "Archive this session?"), list = rows.slice(title + 1, title + 12);
  const foot = list.findIndex((row) => place(row, "enter select · esc back") === left);
  const boxes = foot < 0 ? [] : rows.slice(title + foot + 2).filter((row) => /(?:^|│)[›»!] ?\S/.test(row));
  if (boxes.length > 0 && !boxes.some((row) => row.includes("› Ask a follow-up question"))) return false;
  return foot > 0 && list.slice(0, foot).some((row) => ["› 1. ", "› 2. ", "» 1. ", "» 2. "].some((cursor) => place(row, cursor) === left - 2))
    && !/← for agents|\? for shortcuts|\? \/ esc close|esc to interrupt|(?:\^|ctrl\+)\/ (?:for|to) /.test(rows.filter((row) => row.trim()).at(-1) ?? "");
}

/** rows at the end of the screen a footer is looked for in: two rows of keys (/resume), or one a narrow pane wrapped */
const CODEX_FOOTER_ROWS = 3;

/**
 * Whether one of Codex's own screens has the pane's input instead of its composer: a list (`/model` and its levels,
 * `/permissions`, `/review`, `/theme`, `/resume`, `/experimental`, the folder question), a field (`/rename`, the
 * transcript's Find, the search through earlier prompts), an editor (`/statusline`, `/keymap` and its view that waits
 * for a new key), the agents view or a pager (`/diff`). herdr reports Codex at rest under each of them, so a chat message would be pasted there: a list
 * drops the paste, and the Enter that follows takes the row under the cursor (seen on Codex 0.167: it changed the
 * permission mode, answered the folder question, and under `enter default` would save a model for every new session).
 *
 * Each of them ends the screen with a footer of its keys that names the one leaving it (`enter select · esc back`,
 * `space toggle · ←/→ reorder · enter save · esc cancel`, `? help  esc back  ↑/↓ move  enter open  n new`, `q close`
 * under a pager's keys). The composer ends the screen with its status line and `← for agents · ? for shortcuts`,
 * or with the status line alone over a draft, and names no such key. So the footer is looked for in the last rows
 * of the screen, below the last row Codex marks `›` or `»` (a prompt, its composer, a list's cursor): an answer
 * quoting a footer stands above the composer. A row counts when it begins as a footer does and holds that item
 * whole, by itself or with the rows a narrow pane wrapped it onto, and nothing but rows of keys stands under it. The
 * status line begins with its model, so a thread or a folder named like such an item is not one; a row that goes on
 * from the one above it (cut at a `·`) is that row's end; and a line of a draft that reads like a footer has the
 * status line under it.
 */
export function codexOwnScreenOpen(screen: string): boolean {
  if (codexPagedQuestionOpen(screen)) return true;
  const rows = plainLines(screen, true);
  if (archiveListOpen(rows)) return true;
  const filled = rows.map((row, at) => ({ text: row.trim(), at })).filter(({ text }) => text !== "");
  if (filled.length === 0) return false;
  const end = filled.at(-1)!;
  if (CODEX_HISTORY_SEARCH_RE.test(end.text)) return true;
  const browsing = CODEX_TRANSCRIPT_RE.test(end.text) || (end.text === "Browsing" && rows.every((row) => Bun.stringWidth(row) <= CODEX_TRANSCRIPT_LABEL_COLUMNS));
  // not the end of a status line that a narrow pane cut at a `·`, where a thread or a folder may be named like that
  // footer: such an end is indented as the status line is. The transcript's footer begins its row, whatever the
  // transcript's last line ends with, and under the composer (Codex's `prompt_navigation` snapshot) the status line
  // stands whole over it
  if (browsing && !(/^\s/.test(rows[end.at]!) && /·$/.test(rows[end.at - 1] ?? ""))) return true;
  const marked = findLastIndex(rows, (row) => /^[›»](?:\s|$)/.test(row));
  const tail = filled.filter(({ at }) => at > marked).slice(-CODEX_FOOTER_ROWS);
  // the sentence a view ends with instead of a footer, as one row or wrapped onto two, the first of them no status
  // line (which begins with the model and holds a `·`)
  const ending = tail.slice(-2);
  if (ending.some((_, from) => !ending[from]!.text.includes("·") && CODEX_KEY_CAPTURE_RE.test(ending.slice(from).map((row) => row.text).join(" ")))) return true;
  const starts = tail.map(({ text }) => CODEX_FOOTER_STARTS_RE.test(text));
  for (let first = 0; first < tail.length; first += 1) {
    if (!starts[first] || /·$/.test(rows[tail[first]!.at - 1] ?? "")) continue;
    // the row itself, then with the rows under it, joined as a pane wraps a row: at a space, or after a slash
    for (let last = first; last < tail.length; last += 1) {
      // a footer ends the screen: under it stand only more rows of keys (/resume has two)
      if (!starts.slice(last + 1).every(Boolean)) continue;
      const wrapped = tail.slice(first, last + 1).map((row) => row.text);
      if (CODEX_FOOTER_LEAVES_RE.test(wrapped.join(" ")) || CODEX_FOOTER_LEAVES_RE.test(wrapped.join(""))) return true;
    }
  }
  return false;
}

/**
 * Whether the editor that Codex's Ctrl+G opened has the terminal, or a shell in its place. Codex leaves its box on the
 * screen and says this as the last row of its own; an editor that draws no screen writes right behind it. A draft with
 * a line that begins with these words is taken for it too: then nothing is typed, where the other mistake types into an editor.
 */
export function codexEditorOpen(screen: string): boolean {
  const rows = plainLines(screen, true);
  const marked = findLastIndex(rows, (row) => /^[›»!](?:\s|$)/.test(row));
  return marked >= 0 && rows.slice(marked + 1).some((row) => /^ {2}Save and close external\b/.test(row));
}

/**
 * A list's row under the cursor: where the box has its mark, or (a question's) indented and apart from the last message.
 * The box draws a text that starts with a number the same way; a row right under its first one is a text that quotes a list.
 */
const codexListRow = (row: string, at: number, rows: string[]): boolean => /^\s*[›»]\s+\d+\./.test(row) && (at === 0 || rows.slice(0, at).includes(""));
/** A footer that says what Enter or Esc does, however it words that: no row under the box does while it holds a text. */
const CODEX_ANSWER_KEY_RE = /(?:^|[\s|·(])(?:enter|return|esc(?:ape)?|[⏎↵⎋])\s+\S/i;
/** But for the status line: it begins with its model, and the conversation's title at its end, which goes on in the row below, may say anything. */
const codexStatusLine = (row = ""): boolean => / ·(?: |$)/.test(row) && !CODEX_FOOTER_STARTS_RE.test(row.trim());

/**
 * Whether Codex's own input box is what the live screen ends with: the last row it marks `›` (`»` at Ultra effort), with
 * nothing below it but rows Codex indents (the draft's next lines, its suggestions, its status line
 * and hints) and, on Herdr 1 for Windows, the rule it draws both over the box and under it. A program Codex opened in the
 * same terminal, as the editor of Ctrl+G, draws its own rows from the first column: vim's `~` and message line, nano's
 * keys. Many draw a `!` there: a box marked so, for a shell command, is Codex's only with its "Shell mode" below (0.179.0
 * leaves that out in a side conversation, and while its last row says something else for a moment).
 * What looks like a list or a question is one, unless it holds the very text the caller waits for (`holds`).
 */
export function codexBoxShown(screen: string, holds: () => boolean = () => false): boolean {
  if (codexOwnScreenOpen(screen)) return false;
  const rows = plainLines(screen.trimEnd(), true);
  const marked = findLastIndex(rows, (row) => /^[›»!](?:\s|$)/.test(row));
  if (marked < 0) return false;
  const under = rows.slice(marked + 1);
  if (rows.slice(marked).some(codexListRow)) {
    const edge = findLastIndex(under, (row) => row === "" || /^─{10,}$/.test(row));
    // the rows under it, or the last one where nothing sets them apart
    const foot = under.slice(edge < 0 ? -1 : edge + 1);
    if ((!codexStatusLine(foot[0]) && foot.some((row) => CODEX_ANSWER_KEY_RE.test(row))) || !holds()) return false;
  }
  if (rows[marked]!.startsWith("!") && !under.some((row) => /^ {2,}(?:\S.* )?Shell mode(?: ·|$)/.test(row))) return false;
  const over = rows[marked - 1] ?? "", frame = /^─{10,}$/.test(over) ? over : null;
  return under.every((row) => row === "" || /^ {2}/.test(row) || row === frame);
}

function parseCodexModel(screen: string): ParsedPrompt | null {
  const lines = plainLines(screen, true);
  const hintIndex = findLastIndex(lines, (_, index) => codexModelRowKey(wrapped(lines, index)) !== null);
  if (hintIndex < 0) return null;
  const { rows, first, last, unread } = listRows(lines, hintIndex, CODEX_MODEL_ROW_RE, null);
  if (unread || rows.length < 2 || rows.filter((row) => row.cursor).length !== 1 || lines.slice(last + 1, hintIndex).some((line) => line.trim() !== "")) return null;
  const header = codexModelHeader(lines, first);
  const names = listNames(rows);
  if (header === null || names === null) return null;
  const drawn = names.map(({ name, said }) => ({ label: name.replace(/\s*\(current\)$/, ""), description: said }));
  const selectedIndex = rows.findIndex((row) => row.cursor);
  const footer = codexModelRowKey(wrapped(lines, hintIndex))!;
  const opens = footer.keys !== undefined;
  const models = header.title === "Select Model and Effort";
  const offered = rows.flatMap((_, row) => !models && (CODEX_MODEL_MORE_ROW_RE.test(drawn[row]!.label) || (row === selectedIndex && opens)) ? [] : [row]);
  if (offered.length === 0) return null;
  const current = names.findIndex(({ name }) => /\s\(current\)$/.test(name));
  // "Medium (default)" in use reads as Medium: the tag is the list's, not the level's name
  const now = current >= 0 ? drawn[current]!.label.replace(/\s*\(default\)$/i, "") : null;
  const asked = header.title === "Advanced Reasoning"
    ? now !== null ? own("Select advanced reasoning for this session (currently {level})", { level: now }) : own("Select advanced reasoning for this session")
    : header.model !== undefined
      ? now !== null ? own("Select reasoning level for {model} for this session (currently {level})", { model: header.model, level: now }) : own("Select reasoning level for {model} for this session", { model: header.model })
      : now !== null ? own("Select model for this session (currently {model})", { model: now }) : own("Select model for this session");
  return finishPrompt("codex", {
    kind: "question",
    title: "",
    question: offered.length < rows.length ? own("{question}. More levels are listed in the terminal.", { question: asked }) : asked,
    body: header.notes.join("\n") || null,
    options: offered.map((row) => drawn[row]!),
    multi_select: false,
    custom_option_index: null,
  }, {
    responder: "codex-model", menuLabels: rows.map((row, index) => `${header.title}  ${row.number}. ${drawn[index]!.label}  ${drawn[index]!.description ?? ""}`), selectedIndex,
    optionSteps: offered.map((row) => [...keySteps(navigationKeys(row - selectedIndex)), { pick: true as const }]),
    rowKey: opens ? models ? footer : null : footer,
  });
}

export const readers: readonly DialogReader[] = [
  dialogReader("codex-menu", ["codex"], 10, parseCodexContinueMenu),
  dialogReader("codex-question", ["codex"], 20, (screen) => parseCodexQuestion(screen)),
  dialogReader("codex-async-question", ["codex"], 30, (screen) => parseCodexAsyncQuestion(screen)),
  dialogReader("codex-approval", ["codex"], 40, parseCodexApproval),
  dialogReader("codex-model", ["codex"], 50, parseCodexModel, {
    reread: "before-commit", list: "letter-window", interaction: stepsPickerInteraction(parseCodexModel),
  }),
];
