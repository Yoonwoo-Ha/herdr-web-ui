/** A Codex screen read against rollouts: the parts of it, its footer, and what a conversation said. */
import { parseMarkdown, shownText, type InlineNode } from "../../../../packages/protocol/markdown.ts";
import type { ConversationPart, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { FOOTER, MODEL_ROW } from "./codex-steering.ts";
import { withoutMemoryCitations, parseCodexTranscript } from "./codex-transcript-parser.ts";

export const normalizeDisplay = (text: string): string => text.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");

export const promptKey = (text: string): string => text.normalize("NFKC").replace(/^\s*\u203a/, "").replace(/\s+/g, "");

/**
 * One whose markdown Codex renders its own way (code, emphasis, links) is not found that way, and the
 * terminal stands in rather than a guess at how it rendered.
 */
export const markedDisplay = (text: string): string => text.normalize("NFKC").replace(/\s+/g, "");

/** A tool's call as Codex titles it: a "•" line it starts with what it did or does. */
export const CODEX_TOOL_CALL = /^\u2022 (?:Ran|You ran|Called|Explored|Searched|Waited|Running|Calling|Exploring|Searching|Waiting)(?:\s|$)/;

/**
 * A Codex screen cut at what was typed and what tools did: each prompt (a line Codex starts with
 * "›", a prompt sent or the input box, or an indented "↳", a message queued to be sent), each tool
 * call Codex shows (a "•" line it starts with what it did or does: "Ran", "You ran", "Called",
 * "Explored", "Searched", "Waited", "Running" and so on) and each tool's output (an indented "└"), with
 * the indented and blank lines each wraps onto, and the stretches between them. Neither a prompt nor a
 * tool's call or output is evidence of the conversation shown: any may quote any conversation's answer.
 */
export function codexScreenParts(screen: string): { prompt: boolean; tool?: true; text: string }[] {
  const parts: { prompt: boolean; tool?: true; text: string }[] = [];
  for (const line of screen.split("\n")) {
    const last = parts.at(-1);
    // the input box is marked "»" at Ultra reasoning effort (Codex 0.164 on): a draft in it is no answer shown either
    const prompt = /^(?:[\u203a\u00bb]|\s*\u21b3(?:\s|$))/.test(line);
    // "You ran": a shell command the user ran from the composer, as Codex 0.163 titles it. An answer that
    // starts with one of these words is taken for a call too: telling them apart could show another's chat
    // Codex 0.174 folds the calls below commentary into one indented row behind a disclosure arrow ("\u25b8", "\u25be" when
    // opened, "\u2315" when the last call searched): "4 tool calls \u00b7 Ran x", "Ran 5 commands", or one call's own label
    // ("Running x", "Edited a.ts", an MCP tool's name), four spaces in where an answer wraps at two. That row and the
    // rows it wraps onto belong to the tool.
    const tool = !prompt && (/^\s+\u2514(?:\s|$)/.test(line) || /^ {4,}[\u25b8\u25be\u2315] \S/.test(line) || CODEX_TOOL_CALL.test(line));
    if (prompt || tool) parts.push({ prompt, ...(tool ? { tool } : {}), text: line });
    else if (last !== undefined && (last.prompt || last.tool) && /^(?:\s|$)/.test(line)) last.text += `\n${line}`;
    else if (last !== undefined && !last.prompt && !last.tool) last.text += `\n${line}`;
    else parts.push({ prompt: false, text: line });
  }
  return parts;
}

/**
 * What of an answer to look for on screen: its last 160 letters and digits. Codex shows a
 * markdown link as its label and the target relative to the cwd ("label (docs/x.md)" for
 * `[label](/repo/docs/x.md)`), so the text is cut at link targets, and the anchor is the end of
 * the last piece long enough. Without links, that is the end of the whole text. With the words
 * it is made of, for what another conversation's screen may show of it (mayShowWords).
 */
export function answerAnchor(text: string): Anchor | null {
  // a link shows as its label, then its target its own way: the label's opening "[" is markdown, not text
  const pieces = cutAtLinkTargets(text).map((piece) => {
    const open = piece.target === "" ? -1 : piece.text.lastIndexOf("[");
    return open < 0 ? piece.text : piece.text.slice(0, open) + piece.text.slice(open + 1);
  });
  for (let index = pieces.length - 1; index >= 0; index--) {
    const anchor = normalizeDisplay(pieces[index]!).slice(-160);
    if (anchor.length >= 64 && new Set(anchor).size >= 12) {
      // the whole answer, both ends: each piece exactly, a link's target in the parentheses Codex shows it in
      const whole = new RegExp(`^${pieces.map((piece) => markedDisplay(piece).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\(.*\\)")}$`, "u");
      return { anchor, words: wordsEnding(pieces[index]!, anchor.length), marked: markedEnding(pieces[index]!, anchor.length), whole };
    }
  }
  return null;
}

/** A time of day as Codex writes one in that footer: "7:05 PM" (%-I:%M %p) or "19:05" (%H:%M), never an impossible one. */
const FOOTER_CLOCK = "(?:(?:1[0-2]|[1-9]):[0-5]\\d [AP]M|(?:[01]\\d|2[0-3]):[0-5]\\d)";
/**
 * The footer Codex draws below a finished turn, a line of its own: "Worked for 4s \u2022 7:05 PM", indented; for a
 * turn of another day the clock follows its date ("Oct 29 at 7:05 PM", "Oct 29, 2025 at 7:05 PM", Codex 0.166).
 */
export const CODEX_TURN_FOOTER = new RegExp(`^[ \\t]*Worked for <?\\d+(?:ms|s|m|h)(?: \\d+(?:ms|s|m|h))*(?: \\u2022 (?:[A-Z][a-z]{2} \\d{1,2}(?:, \\d{4})? at )?${FOOTER_CLOCK})?[ \\t]*\\r?$`);

export const endsInTurnFooter = (text: string): boolean => CODEX_TURN_FOOTER.test(text.trimEnd().split("\n").at(-1) ?? "");

export const alnum = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export const collapsed = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A terminal soft wrap may split a word; spaces inside a rendered row still count. */
export function completedRowsMatch(answer: string, screen: string): boolean {
  const expected = collapsed(answer);
  let offsets = new Set([0]);
  for (const row of screen.split("\n").map(collapsed).filter(Boolean)) {
    const next = new Set<number>();
    for (const at of offsets) {
      for (const start of at > 0 && expected[at] === " " ? [at, at + 1] : [at]) {
        if (expected.startsWith(row, start)) next.add(start + row.length);
      }
    }
    if (next.size === 0) return false;
    offsets = next;
  }
  return offsets.has(expected.length);
}

/** Codex repeats a bare URL's destination even when its label is already that URL. */
function codexShownText(nodes: InlineNode[], hiddenTargets?: ReadonlySet<string> | "web"): string | null {
  const rendered = (node: InlineNode): InlineNode => {
    if (node.type === "link" || node.type === "file") {
      const label = shownText(node.children);
      const target = node.type === "link" ? node.href : node.written ?? node.path;
      // A linked source range may appear as the exact file name with its line fragment hidden.
      if (hiddenTargets === "web" && node.type === "file" && label && target !== label
        && target.replace(/#L\d+(?:-L?\d+)?$/, "") === label) return { type: "text", value: label };
      if (label?.trim() && (hiddenTargets === "web"
        ? node.type === "link" && label !== target && /^https?:\/\//i.test(target)
        : node.type === "file" && hiddenTargets?.has(target))) return { type: "text", value: label };
      if (label === target) return { type: "text", value: `${label} (${target})` };
    }
    if (node.type === "strong" || node.type === "em" || node.type === "del") return { ...node, children: node.children.map(rendered) };
    return node;
  };
  return shownText(nodes.map(rendered), true);
}

export function completedAnswerMatches(answer: string, screen: string, hiddenTargets?: ReadonlySet<string> | "web", clipped = false): boolean {
  if (!clipped && completedRowsMatch(answer, screen)) return true;
  const words: string[] = [];
  const starts = new Set<number>();
  let table = false;
  for (const block of parseMarkdown(answer)) {
    if (clipped) starts.add(words.length);
    if (block.type === "heading" && hiddenTargets === "web") {
      const text = codexShownText(block.content, hiddenTargets);
      if (text === null) return false;
      words.push(`${"#".repeat(block.level)} ${text}`);
    } else if (block.type === "paragraph") {
      for (const line of block.lines) {
        const text = codexShownText(line, hiddenTargets);
        if (text === null) return false;
        words.push(text);
      }
    } else if (block.type === "code" && hiddenTargets === "web") {
      words.push(block.value);
    } else if (block.type === "table") {
      table = true;
      for (const row of [block.header, ...block.rows]) {
        const cells = row.map((cell) => codexShownText(cell, hiddenTargets));
        if (cells.some((cell) => cell === null)) return false;
        words.push(cells.join(" "));
      }
    } else if (block.type === "list" && (block.ordered || hiddenTargets === "web")) {
      for (const [index, item] of block.items.entries()) {
        if (item.checked !== undefined || item.blocks?.length) return false;
        const text = codexShownText(item.content, hiddenTargets);
        if (text === null) return false;
        words.push(block.ordered ? `${(block.start ?? 1) + index}. ${text}` : `• ${text}`);
      }
    } else return false;
  }
  const shown = table ? screen.split("\n").filter((line) => !/^[ \t─━]+$/.test(line)).join("\n") : screen;
  if (!clipped) return completedRowsMatch(words.join(" "), shown);
  // A soft wrap can split a word. Count non-space characters to locate the first visible
  // block, then check every row including its punctuation and interior spaces.
  let left = shown.replace(/\s/g, "").length;
  for (let at = words.length - 1; at > 0 && left > 0; at--) {
    left -= words[at]!.replace(/\s/g, "").length;
    if (left === 0 && starts.has(at)) return completedRowsMatch(words.slice(at).join(" "), shown);
  }
  return false;
}

// Codex wraps notices at the pane width, including in the middle of a word. Match only the complete notice.
const CODEX_LIMIT_NOTICE_COMPACT = /^⚠weeklylimit:(?:100|\d{1,2})%left(?:·resetsat(?:1[0-2]|[1-9]):[0-5]\d[AP]Mon\d{1,2}[A-Z][a-z]{2})?·\/status$/;
const CODEX_LIMIT_HEADS_UP_COMPACT = /^⚠Headsup,youhavelessthan(?:100|\d{1,2})%ofyourweeklylimitleft\.Run\/statusforabreakdown\.$/;

function noticeStart(rows: readonly { line: string }[], end: number, kind: "limit" | "heads-up"): number {
  for (let start = end; start >= Math.max(0, end - 4); start--) {
    const joined = rows.slice(start, end + 1).map(({ line }) => line.trim()).join("").replace(/\s/g, "");
    if (kind === "limit" ? CODEX_LIMIT_NOTICE_COMPACT.test(joined) : CODEX_LIMIT_HEADS_UP_COMPACT.test(joined)) return start;
  }
  return end + 1;
}

/**
 * Where a screen shows Codex's last turn finished, as the row of its completed-turn footer (CODEX_TURN_FOOTER):
 * what the turn ended on directly above it, one blank line between, then only blank lines (and Codex's own
 * notices) down to Codex's composer idle and empty ("›" alone or with its placeholder) with nothing below
 * it but Codex's own status rows (FOOTER, at most four, the model row with the rows a long title wraps it onto). Null when the screen shows no such turn: one still under
 * way, a message sent since, or a read cut before the composer.
 */
export function idleTurnFooter(lines: readonly string[], allowComposer = false): number | null {
  const rows = lines.map((line, at) => ({ line, at })).filter(({ line }) => line.trim() !== "");
  // the composer's mark is "»" at Ultra reasoning effort (Codex 0.164 on)
  const composer = rows.length - 1 - [...rows].reverse().findIndex(({ line }) => /^[\u203a\u00bb]/.test(line));
  if (composer >= rows.length || !/^[\u203a\u00bb](?:\s+Ask Codex to do anything)?$/.test(rows[composer]!.line.trim())) return null;
  // Codex 0.174 draws the input box with matching top and bottom rules when its background is unset.
  const at = rows[composer]!.at;
  const top = lines[at - 1]?.trimEnd();
  const bordered = top !== undefined && /^─+$/.test(top) && lines[at + 1]?.trimEnd() === top;
  const status: { line: string; at: number }[] = [];
  for (const row of rows.slice(composer + (bordered ? 2 : 1))) {
    // a conversation's title ends the model row, and the pane wraps it onto the rows right under it, indented as it is (#5552)
    const last = status.at(-1);
    const indent = (line: string) => line.length - line.trimStart().length;
    if (last !== undefined && row.at === last.at + 1 && MODEL_ROW.test(last.line.trim()) && !FOOTER.test(row.line.trim()) && indent(row.line) > 0 && indent(row.line) === indent(last.line)) {
      status[status.length - 1] = { line: last.line + " " + row.line.trim(), at: row.at };
    } else status.push({ ...row });
  }
  if (status.length === 0 || status.length > 4 || !status.every(({ line }) => FOOTER.test(line.trim()))) return null;
  let before = composer - (bordered ? 2 : 1);
  const notices = new Set<string>();
  for (let count = 0; count < 3; count++) {
    let removed = false;
    for (const kind of ["limit", "heads-up"] as const) {
      const start = notices.has(kind) ? before + 1 : noticeStart(rows, before, kind);
      if (start <= before) { notices.add(kind); before = start - 1; removed = true; break; }
    }
    if (removed) continue;
    if (!notices.has("background") && /^\s*[1-9]\d* background terminals? running · \/ps to view · \/stop to close\s*$/.test(rows[before]?.line ?? "")) {
      notices.add("background"); before--; continue;
    }
    break;
  }
  const footer = rows[before];
  if (footer === undefined || !CODEX_TURN_FOOTER.test(footer.line)) {
    // Only the retained-question reader can verify a completed turn without a work footer.
    return allowComposer && !bordered && before === composer - 1 && lines[at - 1]?.trim() === "" ? at : null;
  }
  const index = footer.at;
  return index < 2 || lines[index - 1]!.trim() !== "" || lines[index - 2]!.trim() === "" ? null : index;
}

/**
 * The answer a screen shows Codex finished last (idleTurnFooter), with the prompt of its turn, both
 * whitespace-collapsed: an answer block (its "•" line and the indented lines it wraps onto) directly above
 * that footer. Its prompt begins at the last "›" line above it, and nothing on screen tells where it ends: the
 * rows below it, indented or blank, up to the next row at the start of a line (`rows`, as drawn; the first without
 * its "›") may be the rows it wraps onto and its further paragraphs, or something Codex drew under it (a code block
 * the assistant printed first has no bullet either). So every row it may end on is a reading of it (`prompts`,
 * shortest first), and a conversation asked any of them may be the one shown: read to its first blank row alone,
 * the conversation asked just that paragraph owned the turn of one asked all of it; read to the cell's end alone,
 * the one asked the prompt with those rows pasted under it did.
 */
export function footedAnswer(screen: string): { text: string; prompts: string[]; rows: string[] } | null {
  const lines = screen.split("\n").map((line) => line.replace(/\r$/, ""));
  const index = idleTurnFooter(lines);
  if (index === null) return null;
  let start = index - 2;
  while (start > 0 && /^(?:\s|$)/.test(lines[start]!)) start--;
  if (!lines[start]!.startsWith("\u2022 ")) return null;
  let prompt = start - 1;
  while (prompt >= 0 && !lines[prompt]!.startsWith("\u203a")) prompt--;
  if (prompt < 0) return null;
  let end = prompt + 1;
  while (end < start && /^(?:\s|$)/.test(lines[end]!)) end++;
  const rows = lines.slice(prompt, end);
  rows[0] = rows[0]!.slice(1);
  const prompts = rows.flatMap((row, at) => row.trim() === "" ? [] : [collapsed(rows.slice(0, at + 1).join("\n"))]).filter((reading) => alnum(reading) !== "");
  return { text: lines.slice(start, index - 1).join("\n").slice(2).trim(), prompts, rows };
}

/** An answer without the fence lines of its code blocks, which Codex does not draw: the code between them shows as written. */
export function withoutFences(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    // (the backtick as \x60: the convention tests' scanner pairs backticks as template literals)
    const mark = /^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (mark !== undefined && fence === null) { fence = mark; continue; }
    if (mark !== undefined && fence !== null && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) { fence = null; continue; }
    kept.push(line);
  }
  return kept.join("\n");
}

function lastFinishedAnswer(rollout: string): string | null {
  let last: string | null = null;
  for (const line of rollout.split("\n")) {
    if (!line.includes('"task_complete"')) continue;
    try {
      const payload = (JSON.parse(line) as { payload?: Record<string, unknown> }).payload ?? {};
      if (payload["type"] === "task_complete") last = typeof payload["last_agent_message"] === "string" ? payload["last_agent_message"] : null;
    } catch {}
  }
  return last;
}

const TURN_RECORDS = ['"task_started"', '"turn_started"', '"task_complete"', '"turn_complete"', '"turn_aborted"', '"user_message"', '"agent_message"', '"item_completed"', '"assistant"'];

/**
 * Whether a rollout's read ends inside a turn: one begun (task_started, or what an older Codex records of one: a
 * prompt, an answer) and not ended since (task_complete, turn_aborted). Its screen may show an answer the rollout
 * does not hold yet: Codex writes one only once it is complete (turnAfter).
 */
function turnState(rollout: string): { open: boolean | null; completed: string | null } {
  let open: boolean | null = null;
  let completed: string | null = null;
  for (const line of rollout.split("\n")) {
    if (!TURN_RECORDS.some((marker) => line.includes(marker))) continue;
    try {
      const entry = JSON.parse(line) as { type?: unknown; payload?: Record<string, unknown> };
      const payload = entry.payload ?? {};
      const type = payload["type"];
      if (entry.type === "event_msg" && (type === "task_complete" || type === "turn_complete" || type === "turn_aborted")) {
        open = false;
        completed = type === "task_complete" && !payload["error"] && typeof payload["turn_id"] === "string" ? payload["turn_id"] : null;
      }
      else if (entry.type === "event_msg" && (type === "task_started" || type === "turn_started" || type === "user_message" || type === "agent_message"
        || type === "item_completed" && (payload["item"] as { type?: unknown } | undefined)?.type === "UserMessage")
        || entry.type === "response_item" && type === "message" && payload["role"] === "assistant" && payload["channel"] !== "analysis") open = true;
    } catch {}
  }
  return { open, completed: open === false ? completed : null };
}

export function withoutParens(text: string): string {
  let out = text;
  for (let pass = 0; pass < 4; pass++) {
    const next = out.replace(/\([^()]*\)/g, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * The letters of a text, without what a screen may draw another way than a rollout records it: a parenthesized
 * stretch (a link's target, which Codex draws after its label, relative to the folder: "the runbook
 * (docs/runbook.md)" for `[the runbook](/repo/docs/runbook.md)`), a named entity, a task mark, a tag, every
 * digit (a list Codex numbers itself, a location it writes its own way) and the case of its letters. An autolink
 * (`<https://…>`, `<a@b.c>`) is no tag: Codex draws its address, so its letters stay.
 */
export const bareLetters = (text: string): string => withoutParens(text).replace(/&[A-Za-z][A-Za-z0-9]{1,31};|\[[ xX]\]|<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>\n]{0,40})?\/?>/g, "")
  .normalize("NFKC").toLowerCase().replace(/[^\p{L}]/gu, "");

const unescaped = (json: string): string => json.replace(/\\(?:u([0-9a-fA-F]{4})|([\s\S]))/g, (_escape, hex: string | undefined, char: string) =>
  hex !== undefined ? String.fromCharCode(Number.parseInt(hex, 16)) : char === "n" ? "\n" : char === "t" ? "\t" : char === "r" || char === "b" || char === "f" ? " " : char);

const SIGN_ENTITY = /&(?:amp|lt|gt|quot|apos|nbsp|ensp|emsp|thinsp|middot|bull|hellip|mdash|ndash|lsquo|rsquo|ldquo|rdquo|laquo|raquo|larr|rarr|uarr|darr|harr|times|divide|plusmn|deg|sect|para|copy|reg|cent|pound|euro|yen|shy|zwj|zwnj);/g;

function shownForms(text: string): string[] {
  const forms = [text];
  const add = (form: string) => { if (form !== text && !forms.includes(form)) forms.push(form); };
  if (text.includes("&#") || text.includes("%")) add(decoded(text));
  if (text.includes("][") || text.includes("]:") || text.includes("#L")) add(shownMarkup(text));
  if (text.includes("<oai-mem-citation>")) add(withoutMemoryCitations(text));
  return forms;
}

/**
 * With `words` (the words the text shown ends on, their letters alone: Codex numbers a list itself), a record that
 * holds every one of them counts as well (mayShowWords, as loadedConversation weighs what another conversation may
 * show): Codex draws some answers so that no stretch of the screen is in their record, its words in another order
 * or said again (a table's rows as records, its cells wrapped side by side, a named entity as a letter).
 */
function saidAnywhere(rollout: string, letters: string, bare: string, words: readonly string[] | null = null): boolean {
  let said = "";
  const ends: number[] = [];
  let stripped = "";
  const weigh = (text: string) => {
    for (const form of shownForms(text)) {
      const pieces = saidText(form);
      said += pieces.join("") + (pieces.length > 1 ? normalizeDisplay(form) : "") + (form.includes("&") ? entityForm(form.replace(SIGN_ENTITY, " ")) : "");
      // (the backtick as \x60: the convention tests' scanner pairs backticks as template literals)
      stripped += bareLetters(form.includes("\x60\x60\x60") || form.includes("~~~") ? withoutFences(form) : form);
    }
  };
  for (const line of rollout.split("\n")) {
    const record = parseJson(line);
    if (record !== undefined) for (const text of deepStrings(record)) weigh(text);
    // its escapes read once, and twice: a tool's output is JSON in a string
    else if (line.trim() !== "") for (const text of new Set([line, unescaped(line), unescaped(unescaped(line))])) weigh(text);
    if (said.length > (ends.at(-1) ?? 0)) ends.push(said.length);
  }
  return holdsStretch(said, letters) || holdsStretch(stripped, bare) || words !== null && mayShowWords(words, { text: said, ends });
}

/**
 * Whether `said` holds a stretch of `shown`: all of it when it is short, else any 48 of its characters, taken
 * every 16. What Codex draws another way than a rollout records it changes a letter here and there (an entity
 * that is a letter, a mark), not every stretch: a conversation that holds any stretch of the text shown may be
 * the one that said it.
 */
function holdsStretch(said: string, shown: string): boolean {
  if (shown.length <= 48) return shown !== "" && said.includes(shown);
  for (let at = 0; at + 48 <= shown.length; at += 16) if (said.includes(shown.slice(at, at + 48))) return true;
  return said.includes(shown.slice(-48));
}

interface Told { any: boolean; footerEnded: boolean; users: string[]; lastAnswer: string | undefined }

interface ReadFacts {
  turn?: ReturnType<typeof turnState>;
  ended?: { answer: string | null };
  last?: { turn: { asked: string | null; answer: string; turn: string } | null };
  finished?: string[];
  asked?: string[];
  unfinished?: boolean;
  told?: Told;
  said: Map<string, boolean>;
}
const readFacts = new Map<string, ReadFacts>();
const readStamps = new WeakMap<object, { text: string; stamp: string }>();

export function stampOf(candidate: { path: string; text: string }): string {
  const known = readStamps.get(candidate);
  if (known !== undefined && known.text === candidate.text) return known.stamp;
  const stamp = `${candidate.text.length}:${Bun.hash(candidate.text)}`;
  readStamps.set(candidate, { text: candidate.text, stamp });
  return stamp;
}

function factsOf(candidate: { path: string; text: string }): ReadFacts {
  const stamp = stampOf(candidate);
  const facts = readFacts.get(stamp) ?? { said: new Map<string, boolean>() };
  readFacts.delete(stamp);
  readFacts.set(stamp, facts);
  if (readFacts.size > 128) readFacts.delete(readFacts.keys().next().value!);
  return facts;
}

export type Candidate = { path: string; text: string };
const turnStateOf = (candidate: Candidate) => factsOf(candidate).turn ??= turnState(candidate.text);
export const turnOf = (candidate: Candidate): boolean | null => turnStateOf(candidate).open;
export const completedTurnOf = (candidate: Candidate): string | null => turnStateOf(candidate).completed;
export const endedOn = (candidate: Candidate): string | null => (factsOf(candidate).ended ??= { answer: lastFinishedAnswer(candidate.text) }).answer;
export const lastTurnOf = (candidate: Candidate): { asked: string | null; answer: string; turn: string } | null => (factsOf(candidate).last ??= { turn: lastFinishedTurn(candidate.text) }).turn;
export const finishedOf = (candidate: Candidate): string[] => factsOf(candidate).finished ??= finishedAnswerTexts(candidate.text);
export const askedOf = (candidate: Candidate): string[] => factsOf(candidate).asked ??= askedPrompts(candidate.text);
export const unfinishedOf = (candidate: Candidate): boolean => factsOf(candidate).unfinished ??= endsOnUnfinishedAnswer(candidate.text);
export function toldOf(candidate: Candidate): Told {
  const facts = factsOf(candidate);
  if (facts.told === undefined) {
    const turns = turnsOf(candidate);
    const answers = answersOf(turns);
    facts.told = {
      any: turns.length > 0,
      footerEnded: answers.some(endsInTurnFooter),
      users: turns.filter((turn) => turn.role === "user").map((turn) => alnum(turn.parts.filter((part) => part.kind === "text").map((part) => part.text).join("\n"))),
      lastAnswer: answers.at(-1),
    };
  }
  return facts.told;
}

export const underWay = (candidate: Candidate, whole: (path: string) => boolean): boolean => turnOf(candidate) ?? !whole(candidate.path);

export function saidBy(candidate: Candidate, letters: string, bare: string, words: readonly string[] | null): boolean {
  const { said } = factsOf(candidate);
  const asked = `${letters}\0${bare}\0${words === null ? "" : words.join(" ")}`;
  let known = said.get(asked);
  if (known === undefined) {
    known = saidAnywhere(candidate.text, letters, bare, words);
    said.set(asked, known);
    if (said.size > 8) said.delete(said.keys().next().value!);
  }
  return known;
}

const saidInLeads = new Map<string, boolean>();
export function saidInLead(lead: string, letters: string, bare: string, words: readonly string[] | null): boolean {
  const asked = `${lead.length}:${Bun.hash(lead)}\0${letters}\0${bare}\0${words === null ? "" : words.join(" ")}`;
  const known = saidInLeads.get(asked) ?? saidAnywhere(lead, letters, bare, words);
  saidInLeads.delete(asked);
  saidInLeads.set(asked, known);
  if (saidInLeads.size > 256) saidInLeads.delete(saidInLeads.keys().next().value!);
  return known;
}

export const askedAsShown = (asked: string, rows: readonly string[]): boolean => rows.some((row, at) => row.trim() !== "" && completedRowsMatch(asked, rows.slice(0, at + 1).join("\n")));

function finishedAnswerTexts(rollout: string): string[] {
  return rollout.split("\n").flatMap((line) => {
    if (!line.includes('"task_complete"')) return [];
    try {
      const payload = (JSON.parse(line) as { payload?: Record<string, unknown> }).payload ?? {};
      return payload["type"] === "task_complete" && typeof payload["last_agent_message"] === "string" ? [payload["last_agent_message"]] : [];
    } catch { return []; }
  });
}

/** A hook's message as Codex draws it under an answer: "↳ Hook · ...", wrapped at the terminal's edge. */
export const HOOK_ROW = /^\s*↳ Hook · /;
/** Codex's hint row under the composer ("← for agents · ? for shortcuts"), which a narrow pane cuts short. */
export const HINT_ROW = /^\s*(?:←|\?\s+for\b)/;

/**
 * A screen as the footer paths read it, as the reporter of #3262 saw it live (2026-11-07, Codex 0.164): without
 * the hooks' messages Codex draws between an answer and its footer (a Stop hook's: each "↳ Hook ·" row, the
 * lines it wraps onto up to the next blank line, and that blank line), and without the hint row under the idle
 * composer, which a split pane cuts ("? for shortcu") so FOOTER no longer reads it. The model row (FOOTER) must
 * still be there. An answer may hold a paragraph shaped like a hook row, drawn the same way: what is left then
 * reads as a shorter answer, which binds nothing by itself (the conversation that gave the whole answer was asked
 * the prompt shown, and keeps any other from owning the turn: footedTurnOwner).
 */
export function footedView(screen: string): string {
  const lines = screen.split("\n");
  let composer = -1;
  for (let at = lines.length - 1; at >= 0; at--) if (/^[›»]/.test(lines[at]!)) { composer = at; break; }
  const kept: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    if (composer >= 0 && at > composer && HINT_ROW.test(lines[at]!)) continue;
    if (!HOOK_ROW.test(lines[at]!)) { kept.push(lines[at]!); continue; }
    while (at + 1 < lines.length && lines[at + 1]!.trim() !== "") at++;
    if (at + 1 < lines.length) at++;
  }
  return kept.join("\n");
}

export function turnless(candidate: { path: string; text: string }): boolean {
  return !toldOf(candidate).any && askedOf(candidate).length === 0 && finishedOf(candidate).length === 0
    && !candidate.text.includes('"task_complete"') && turnOf(candidate) !== true;
}

function askedPrompts(rollout: string): string[] {
  const asked = new Map<string, string>();
  for (const line of rollout.split("\n")) {
    if (!line.includes('"item_completed"')) continue;
    try {
      const payload = (JSON.parse(line) as { payload?: Record<string, unknown> }).payload ?? {};
      const turn = payload["turn_id"];
      const item = payload["item"] as { type?: unknown; content?: unknown } | undefined;
      if (typeof turn !== "string" || payload["type"] !== "item_completed" || item?.type !== "UserMessage" || !Array.isArray(item.content)) continue;
      asked.set(turn, (asked.get(turn) ?? "") + item.content.map((part: { text?: unknown }) => typeof part?.text === "string" ? part.text : "").join(""));
    } catch {}
  }
  return [...asked.values()];
}

function endsOnUnfinishedAnswer(rollout: string): boolean {
  let open = false;
  for (const line of rollout.split("\n")) {
    if (!line.includes('"assistant"') && !line.includes('"agent_message"') && !line.includes('"task_complete"')) continue;
    try {
      const entry = JSON.parse(line) as { type?: unknown; payload?: Record<string, unknown> };
      const payload = entry.payload ?? {};
      if (payload["type"] === "task_complete") open = false;
      else if (entry.type === "event_msg" && payload["type"] === "agent_message"
        || entry.type === "response_item" && payload["type"] === "message" && payload["role"] === "assistant" && payload["channel"] !== "analysis") open = true;
    } catch {}
  }
  return open;
}

function lastFinishedTurn(rollout: string): { asked: string | null; answer: string; turn: string } | null {
  const asked = new Map<string, string>();
  let last: { asked: string | null; answer: string; turn: string } | null = null;
  for (const line of rollout.split("\n")) {
    if (!line.includes('"item_completed"') && !line.includes('"task_complete"')) continue;
    try {
      const payload = (JSON.parse(line) as { payload?: Record<string, unknown> }).payload ?? {};
      const turn = payload["turn_id"];
      if (typeof turn !== "string") continue;
      const item = payload["item"] as { type?: unknown; content?: unknown } | undefined;
      if (payload["type"] === "item_completed" && item?.type === "UserMessage" && Array.isArray(item.content)) {
        asked.set(turn, (asked.get(turn) ?? "") + item.content.map((part: { text?: unknown }) => typeof part?.text === "string" ? part.text : "").join(""));
      } else if (payload["type"] === "task_complete") {
        last = typeof payload["last_agent_message"] === "string" ? { asked: asked.get(turn) ?? null, answer: payload["last_agent_message"], turn } : null;
      }
    } catch {}
  }
  return last;
}

/**
 * A screen's answers, each as it would be compared whole: a line at the start of the screen's line (a "\u2022"
 * or "\u25e6" one, without its bullet, `bulleted`) with the indented and blank lines below it, up to the next such
 * line or a "\u2500" rule Codex draws below a finished turn.
 */
export function shownBlocks(text: string): { text: string; bulleted: boolean }[] {
  const blocks: { text: string; bulleted: boolean }[] = [];
  let open = false;
  for (const line of text.split("\n")) {
    // Codex indents what an answer wraps onto: a line at the start of the screen's line begins another
    if (/^\u2500/.test(line)) open = false;
    else if (open && /^(?:\s|$)/.test(line)) blocks[blocks.length - 1]!.text += `\n${line}`;
    else if (line.trim() !== "") {
      blocks.push({ text: line.replace(/^[\u2022\u25e6]\s?/, ""), bulleted: /^[\u2022\u25e6]/.test(line) });
      open = true;
    }
  }
  return blocks;
}

export interface Anchor { anchor: string; words: string[]; marked: string; whole: RegExp }

function markedEnding(text: string, letters: number): string {
  const marked = markedDisplay(text);
  let at = marked.length;
  for (let counted = 0; at > 0 && counted < letters;) if (/[\p{L}\p{N}]/u.test(marked[--at]!)) counted++;
  return marked.slice(at);
}

export function wordsEnding(text: string, length: number, between = /[^\p{L}\p{N}]+/u): string[] {
  const words = text.normalize("NFKC").split(between).filter(Boolean);
  const taken: string[] = [];
  for (let index = words.length - 1, left = length; index >= 0 && left > 0; index--) {
    const word = words[index]!;
    taken.push(word.length > left ? word.slice(-left) : word);
    left -= word.length;
  }
  return taken.reverse();
}

/** What the agent said, as a screen shows it: a failed request's error is Codex's own line on screen, not an answer, and reads differently there. */
export const spoken = (part: ConversationPart): part is Extract<ConversationPart, { kind: "text" }> => part.kind === "text" && part.failed !== true;
export const answersOf = (turns: ConversationTurn[]) => turns.filter((turn) => turn.role === "assistant")
  .flatMap((turn) => turn.parts).filter(spoken).map((part) => part.text);

const parsedTurns = new WeakMap<object, { text: string; turns: ConversationTurn[] }>();
export function turnsOf(candidate: { path: string; text: string }): ConversationTurn[] {
  const known = parsedTurns.get(candidate);
  if (known !== undefined && known.text === candidate.text) return known.turns;
  const turns = parseCodexTranscript(candidate.text, Infinity);
  parsedTurns.set(candidate, { text: candidate.text, turns });
  return turns;
}

export interface FootedTurn { path: string; asked: string; answer: string; askedElsewhere: (unread: boolean) => boolean }

export function saidText(text: string): string[] {
  return cutAtLinkTargets(text).map((piece) => normalizeDisplay(piece.text));
}

export interface Said { text: string; ends: readonly number[] }

const WORD_CHECKS = 2048;
const WORD_BUDGET = 1 << 23;

/**
 * Codex renders an answer's markdown, so a screen may show its words in another order (a table's
 * rows as records), without what it leaves out or decodes (a link's folder, a query, an entity)
 * and with words joined (emphasis inside a word), but each word it shows of a record is in that
 * record's text: it may when one of its records holds every word.
 */
export function mayShowWords(words: readonly string[], { text, ends }: Said): boolean {
  const last = ends.at(-1);
  if (last === undefined || words.length === 0) return false;
  const longest = [...new Set(words)].sort((one, other) => other.length - one.length);
  const entities = text.lastIndexOf(ENTITY, last - 1) >= 0;
  let rarest: string | null = longest[0]!;
  let fewest = Infinity;
  for (const word of longest.slice(0, 3)) {
    let count = 0;
    for (let at = text.indexOf(word); at >= 0 && at < last && count <= WORD_CHECKS; at = text.indexOf(word, at + 1)) count++;
    if (count === 0) {
      if (!entities) return false;
      rarest = null;
      break;
    }
    if (count < fewest) {
      fewest = count;
      rarest = word;
    }
  }
  if (rarest !== null && fewest > WORD_CHECKS) return true;
  const weighedRecords = new Set<number>();
  let weighed = 0;
  const steps = { left: ENTITY_STEPS };
  for (const needle of [rarest, entities ? ENTITY : null]) {
    if (needle === null) continue;
    for (let at = text.indexOf(needle); at >= 0 && at < last;) {
      let record = 0;
      for (let high = ends.length - 1; record < high;) {
        const middle = (record + high) >> 1;
        if (ends[middle]! > at) high = middle;
        else record = middle + 1;
      }
      at = text.indexOf(needle, ends[record]!);
      if (weighedRecords.has(record)) continue;
      weighedRecords.add(record);
      const said = text.slice(record > 0 ? ends[record - 1]! : 0, ends[record]!);
      weighed += said.length;
      if (weighedRecords.size > WORD_CHECKS || weighed > WORD_BUDGET) return true;
      if (longest.every((word) => said.includes(word) || (said.includes(ENTITY) && throughEntities(said, word, steps)))) return true;
    }
  }
  return false;
}

/**
 * Where a record's text has a named entity (`&eacute;`), the form readSaid keeps of it has this in
 * its place: Codex shows it as up to a few letters (a ligature, an accented letter) or none.
 */
const ENTITY = "\uE000";

const ENTITY_STEPS = 1 << 20;

function throughEntities(text: string, word: string, steps: { left: number }): boolean {
  for (let entity = text.indexOf(ENTITY); entity >= 0; entity = text.indexOf(ENTITY, entity + 1)) {
    for (let start = Math.max(0, entity - word.length); start <= entity; start++) {
      let reached = new Set([0]);
      for (let at = start; at < text.length && reached.size > 0 && at - start <= 4 * word.length; at++) {
        if (--steps.left < 0) return true;
        const next = new Set<number>();
        for (const done of reached) {
          if (text[at] === ENTITY) for (let more = 0; more <= 3 && done + more <= word.length; more++) next.add(done + more);
          else if (word[done] === text[at]) next.add(done + 1);
        }
        if (next.has(word.length)) return true;
        reached = next;
      }
    }
  }
  return false;
}

export function entityForm(text: string): string {
  const pieces = text.split(/&[A-Za-z][A-Za-z0-9]{1,31};/);
  return pieces.length > 1 ? pieces.map(normalizeDisplay).join(ENTITY) : "";
}

/**
 * A scan, not a split at /\]\([^)\s]*\)/: that rescans to the end of the
 * text from every "](" no ")" closes, quadratic in a text full of them.
 */
export function cutAtLinkTargets(text: string): { text: string; target: string }[] {
  const pieces: { text: string; target: string }[] = [];
  let start = 0;
  let search = 0;
  for (let at = text.indexOf("](", search); at >= 0; at = text.indexOf("](", search)) {
    let end = at + 2;
    // Codex renders absolute local paths with spaces as file links, shortening the target
    // relative to cwd. Those spaces are part of the path, not the end of its destination.
    const local = /^<?(?:\/|[A-Za-z]:[\\/])/.test(text.slice(end, end + 4));
    if (text[end] === "<") {
      while (end < text.length && text[end] !== ">" && !/[\r\n]/.test(text[end]!)) end++;
      if (text[end] !== ">") { search = end; continue; }
      end++;
    } else {
      while (end < text.length && text[end] !== ")" && !/[\r\n]/.test(text[end]!)
        && (local || !/\s/.test(text[end]!))) end++;
    }
    if (text[end] !== ")") { search = end; continue; }
    pieces.push({ text: text.slice(start, at), target: text.slice(at + 2, end) });
    start = search = end + 1;
  }
  pieces.push({ text: text.slice(start), target: "" });
  return pieces;
}

/**
 * null for one with a link: Codex shows `[label](target)` as "label (target)" with the target its
 * own way, so the answer is not one run of text there, and its pieces alone are short common words.
 */
function shownAnswer(text: string): string | null {
  return cutAtLinkTargets(text).length > 1 ? null : normalizeDisplay(text).slice(-160);
}

export function newestAnswersShown(display: string, answers: string[]): { text: string; index: number; at: number }[] | null {
  const newest = answers.slice(-5).map(shownAnswer).reverse();
  for (const skip of [0, 1]) {
    let before = display.length;
    const shown: { text: string; index: number; at: number }[] = [];
    for (const [offset, answer] of newest.slice(skip, skip + 4).entries()) {
      const at = answer === null || answer.length < 16 || answer.length > before ? -1 : display.lastIndexOf(answer, before - answer.length);
      if (at < 0) break;
      before = at;
      shown.push({ text: answer!, index: answers.length - 1 - skip - offset, at });
      const joined = shown.map((answer) => answer.text).join("");
      if (shown.length >= 2 && joined.length >= 64 && new Set(joined).size >= 12) return shown;
    }
  }
  return null;
}

export const stringsIn = (value: unknown): string[] => typeof value === "string" ? [value]
  : value !== null && typeof value === "object" ? Object.values(value).flatMap(stringsIn) : [];

export const parseJson = (json: string): unknown => { try { return JSON.parse(json); } catch { return undefined; } };

/**
 * Every string in a value, however deep, and those of JSON a string holds: a tool call's arguments
 * are JSON in a string, whose escapes (a "\n") would read as letters.
 */
export const deepStrings = (value: unknown): string[] => stringsIn(value)
  .flatMap((string) => /^\s*[[{]/.test(string) ? [string, ...deepStrings(parseJson(string))] : [string]);

/**
 * A text with markdown a screen does not show as written: a reference link's `[name]` and its
 * definition left out (which would split a word of a script without spaces), and a `#L12C3` or
 * `#L12-L34` location as the numbers Codex shows for it (`:12:3`, `:12-34`).
 */
export function shownMarkup(text: string): string {
  return text.replace(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm, "").replace(/\]\[[^\]\n]*\]/g, "]")
    .replace(/#L(\d+)(?:C(\d+))?(?:-L(\d+)(?:C(\d+))?)?/g, (_location, ...numbers: (string | undefined)[]) =>
      `:${numbers.slice(0, 4).filter((number) => number !== undefined).join(":")}`);
}

/**
 * A text with the escapes a screen shows as letters or digits decoded: numeric HTML entities
 * ("&#101;") and percent escapes ("%65"). The named entities markdown text holds (`&amp;`) show as
 * punctuation, which normalizeDisplay leaves out.
 */
export function decoded(text: string): string {
  return text.replace(/&#(\d{1,7});|&#[xX]([0-9A-Fa-f]{1,6});/g, (entity, decimal: string | undefined, hex: string | undefined) => {
    const code = decimal === undefined ? Number.parseInt(hex!, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  }).replace(/(?:%[0-9A-Fa-f]{2})+/g, (escaped) => { try { return decodeURIComponent(escaped); } catch { return escaped; } });
}
