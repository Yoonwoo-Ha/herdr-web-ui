import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, type Cell, cells, joined, linesOf, numbered, paragraphs, parted, placed, type Row, showsText, unsaidUnder } from "../screen.ts";

/**
 * Codex puts a dialog in the place of its input line: a title out of a few, what it is about, numbered answers with `›`
 * at one of them, and its keys as the last thing on the screen. Nothing marks where it begins but the title, so what has
 * another title is no question here, and neither is a screen that shows two of them.
 */
interface Dialog {
  asked: Asked;
  rows: Row[];
  cursor: number;
  /** The row that takes own words, as a note beside it, and the note so far: null while its line is not open. */
  write: number | null;
  note: string[] | null;
  /** The keys are on the answers, as where somebody came back to a question that has a note. */
  beside: boolean;
  /** The key that takes the row at `›`. */
  take: string;
}

const TITLE = /^ {2}(?:Would you like to |Do you want to approve |Implement this plan\?|Enable full access\?|Folder access$|Hooks need review$|Advanced Reasoning$|Select Reasoning Level for(?: |$)|Question \d+\/\d+|Update available · |Field 1\/1(?: |$))/;
const WORKTREE = "Where should the new conversation run?";
const beginsWorktree = (line: string): boolean => line.startsWith("  Where should the") && WORKTREE.startsWith(line.slice(2));
const KEYS = /^(?:press enter to confirm or esc to cancel|enter to submit [|]? ?esc to cancel|enter (?:select|continue|default|confirm|session|apply) · .*|tab to add notes [|]? ?enter to submit .*|tab or esc to clear notes [|]? ?enter to submit (?:answer|all)(?: [|]? ?←\/→ to navigate questions)?)$/i;
/** `[… 76 lines] ^a view all` under the part of a long command that is shown. */
const CUT = /^\s*\[… \d+ lines\]/;
/** Under its input line, which stays on the screen, while a program that Ctrl+G opened has the terminal: whatever is typed goes to that one. It begins to write right behind these words. */
const EDITOR = /^ {2}Save and close external\b/;
/** In the same place while Ctrl+R looks through what was sent before: what is typed is looked for, and Enter takes what was found. */
const SEARCH = /^ {2}reverse-i-search:/;
/** Right over its input line, while it goes on with its work: questions that wait for no answer. It takes them away after half a minute, with the end of the turn and with the next message. */
const ASIDE = /^ {2}\? (\d+) questions?(?: · \S+)?$/;

function dialogOn(screen: Screen): Dialog | null {
  const lines = linesOf(screen);
  while (lines.at(-1) === "") lines.pop();
  // no blank line stands over the keys where the pane is full
  const keysAt = lines.findIndex((_, at) => at >= lines.length - 4 && KEYS.test(joined(lines.slice(at))));
  const keys = joined(lines.slice(keysAt));
  const pane = Math.max(...Bun.stripANSI(screen).split(/\r?\n/).map((line) => Bun.stringWidth(line)));
  const start = lines.findLastIndex((line) => /^[ ›]+1\. /.test(line));
  const titles = lines.flatMap((line, at) => at < start && (TITLE.test(line) || beginsWorktree(line)) ? [at] : []);
  if (keysAt < 0 || titles.length !== 1) return null;

  const stop = lines.findIndex((line, at) => at > start && (!line || /^ *─+$/.test(line) || at === keysAt));
  const block = lines.slice(start, stop);
  const marked = block.flatMap((line, at) => /^ *› /.test(line) ? [at] : []);
  const rows = numbered(block.map((line) => line.replace("›", " "))), cursor = rows?.findIndex(({ at }) => at === marked[0]) ?? -1;
  if (!rows || rows.length < 2 || marked.length !== 1 || cursor < 0) return null;
  const typed = lines.slice(stop, keysAt).filter((line) => !/^[ ─]*$/.test(line));
  const on = { rows, cursor, write: null, note: null, beside: true, take: /\bs session\b/.test(keys) ? "s" : "enter" };

  const [title, ...about] = paragraphs(lines.slice(titles[0], start)) as [string[], ...string[][]];
  const field = /^ {2}Field/.test(title[0]!), rest = about.flat();
  // of what a tool is given it shows three things, and the beginning of each: fewer stand on fewer rows
  const cut = rest.some((line) => CUT.test(line) || (field && line.endsWith("..."))) || (field && rest.length > 2);
  const told = about.map((part) => part.filter((line) => !CUT.test(line)).map((line) => line.slice(2)).join("\n")).filter(Boolean).join("\n\n") || null;

  if (/^ {2}Question/.test(title[0]!)) {
    const words = [title.slice(1), ...about].filter((part) => part.length > 0), options = columns(rows, pane);
    const open = /^tab or esc/i.test(keys);
    if (!options || words.length === 0 || options.at(-1)!.label !== "None of the above" || (typed.length > 0) !== open || (open && !/^ {2}› /.test(typed[0]!))) return null;
    const [, at, all] = /^ {2}Question (\d+)\/(\d+)/.exec(title[0]!)!.map(Number), beside = !open || keys.includes("←"), back = keys.includes("←") && at! > 1;
    const note = open ? [typed[0]!.slice(4), ...typed.slice(1)] : null, own = joined(note ?? []).replace(/^Add notes$/, "");
    return {
      ...on, write: rows.length - 1, note, beside,
      asked: { text: asProse(words, pane - 2), about: null, ...placed(at!, all!), many: false, write: true, prose: true, ...back ? { back: "left" } : {}, ...own && beside ? { given: { options: cursor < rows.length - 1 ? [String(cursor + 1)] : [], text: own } } : {}, options: options.slice(0, -1) },
    };
  }
  if (typed.length > 0) return null;
  if (beginsWorktree(title[0]!)) {
    const text = joined(title);
    if (text !== WORKTREE || keys !== "enter select · esc back" || rows.length !== 2) return null;
    // In narrow panes Codex drops the descriptions and wraps the labels themselves.
    const options = columns(rows, pane) ?? plain(rows, pane);
    if (options[0]?.label !== "Use current Git worktree" || options[1]?.label !== "Create new Git worktree") return null;
    return { ...on, asked: { text, about: told, many: false, write: false, options } };
  }
  if (/^ {2}Folder access/.test(title[0]!)) {
    const text = joined(about.flat());
    return text ? { ...on, asked: { text, about: title.slice(1).map((line) => line.trim()).join(""), many: false, write: false, options: plain(rows, pane) } } : null;
  }
  if (/^ {2}Update/.test(title[0]!)) {
    const [text, notes] = joined(title).split(/ (?=Release notes: )/) as [string, string?];
    return { ...on, asked: { text, about: notes?.replace(/(?<=https:\S*) /g, "") ?? null, many: false, write: false, options: plain(rows, pane, /[-/]$/) } };
  }
  if (/^ {2}Hooks/.test(title[0]!)) return { ...on, asked: { text: title[0]!.trim(), about: joined(title.slice(1)), many: false, write: false, options: plain(rows, pane) } };
  // whether a tool of an MCP server may be used
  const text = field ? joined(title.slice(1), pane - 4) : joined(title);
  const options = /^ {2}(?:Would|Do) you/.test(title[0]!) ? plain(rows, pane) : columns(rows, pane);
  // the agent writes its reason and the command, whose first line may be empty: from the first of such signs on, all may be the command
  const command = !cut && /^ {2}Would you like to run\b/.test(title[0]!) ? /^\$\s[^]*/m.exec(told ?? "")?.[0] : undefined;
  return options && text ? { ...on, asked: { text, about: told, ...command ? { command } : {}, ...cut ? { cut } : {}, many: false, write: false, options } } : null;
}

/** The number of the answer that `›` stands at. */
export const chosen = (screen: Screen): string | null => { const on = dialogOn(screen); return on && String(on.cursor + 1); };

/** Words that Codex wrapped at `width`: at a space, and after a hyphen within a word too. */
const whole = (lines: readonly string[], width: number, within = /[\p{L}\p{N}]-$/u): string =>
  joined(lines.map((line) => line.trimEnd().replace(within, "$&\0")), width).replace(/\0 (?=[\p{L}\p{N}])|\0/gu, "");

/** Answers with nothing beside them but their key, `(y)`. */
const plain = (rows: readonly Row[], width: number, within?: RegExp): Asked["options"] =>
  rows.map(({ label, more, indent }, at) => ({ id: String(at + 1), detail: null, label: whole([label, ...more], width - indent, within).replace(/ \((?:[a-z]|esc)\)$/, "") }));

/** Answers with a second column, or none in a narrow pane; null where that column cannot be told. */
function columns(rows: readonly Row[], pane: number): Asked["options"] | null {
  const second = rows.flatMap(({ label }) => { const [first] = /^.*?\S {2,}(?=\S)/.exec(label) ?? []; return first ? [Bun.stringWidth(first)] : []; });
  const width = Math.min(...second);
  if (width === Infinity) return rows.some(({ more }) => more.length > 0) ? null : plain(rows, pane);
  const parts = rows.map(({ label, more }) => [label, ...more].map((line) => parted(line, width)));
  if (parts.flat().some(([first, rest]) => rest && !/^ *$| {2}$/.test(first))) return null;
  return parts.map((lines, at) => ({ id: String(at + 1), label: whole(lines.map(([first]) => first), width - 2), detail: joined(lines.map(([, rest]) => rest)) || null }));
}

export const question = (screen: Screen): Asked | null | false =>
  dialogOn(screen)?.asked ?? (asides(screen) ? false : null);

const DOTS = /[\u2801-\u28ff]/g;
/** Under its name Codex 0.180 lets dots of Braille drift over a new conversation for a quarter of a minute, also through its input line, which takes words all the while. */
function withoutDots(screen: Screen): Screen {
  // they are grey, or of a colour of their own; what somebody wrote is neither, and has the colour of the line's sign where that stands on a ground
  const styled = screen.includes("\x1b["), sign = styled && screen.search(DOTS) >= 0 ? screen.split("\n").flatMap(cells).findLast(({ char, back }) => char === "›" && back !== "") : undefined;
  const isDrift = ({ dim, color, back }: Cell): boolean => dim || (color !== "" && (back === "" || (sign !== undefined && color !== sign.color)));
  const plain = screen.split("\n").map((row) => {
    if (!styled || row.search(DOTS) < 0) return row.replace(DOTS, " ");
    const drifts = cells(row).flatMap((cell) => cell.char.match(DOTS)?.map(() => isDrift(cell)) ?? []);
    return row.replace(DOTS, (dot) => drifts.shift() ? " " : dot);
  }).join("\n");
  return /^ *>_ OpenAI Codex \(v\d[^)\n]*\)\s*$/m.test(Bun.stripANSI(plain)) ? plain : screen;
}

/** Those that wait beside its work: the same words further up are somebody's. */
export function asides(given: Screen): number | null {
  const screen = withoutDots(given), lines = linesOf(screen), at = dialogOn(screen) || input(screen) === null ? undefined : composer(lines)?.[0];
  if (at === undefined) return null;
  const over = lines.slice(0, at).filter((line, row) => line && !(row === at - 1 && /^─+$/.test(line)));
  // its key stands under them, where there is one
  return Number(ASIDE.exec(over.at(/^ {4}\S.* to answer$/.test(over.at(-1) ?? "") ? -2 : -1) ?? "")?.[1] ?? 0);
}

export function press(screen: Screen, { options, text, over }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked, cursor, write, note, beside, take } = dialog;
  const row = text ? write : asked.options.findIndex(({ id }) => id === options[0]);
  if (row === null || row < 0 || options.length !== (text ? 0 : 1)) return null;
  const at = JSON.stringify([cursor, note, beside]), same = note !== null && text !== null && showsText(note, text);
  // the first one goes to the note, the next one takes it away
  if (note !== null && !same && over?.text && showsText(note, over.text)) return { at, key: "tab" };
  // the words that stand beside an answer go with it, but with no other one than they were seen at
  if (same && beside && over?.options[0] !== asked.options[cursor]?.id) return null;
  if (same && beside && cursor !== write) return { at, key: take, last: true };
  // a note somebody began in the terminal stays theirs
  if (note !== null && (beside ? !same : row !== cursor || !text)) return null;
  if (row !== cursor) return { at, key: row > cursor ? "down" : "up" };
  if (text && (note === null || beside)) return { at, key: "tab" };
  if (text && note?.join() === "Add notes") return text.trim() === "Add notes" ? null : { at, text };
  if (text && !showsText(note!, text)) return null;
  return { at, key: take, last: true };
}

/**
 * The composer stands over the line with the model and the folder, between two rules, or on a background of its own
 * where the terminal has told Codex its colours. Its own words in it are grey; without colours nobody can tell.
 */
export function input(given: Screen): "empty" | "draft" | null {
  const screen = withoutDots(given), raw = screen.split(/\r?\n/), lines = linesOf(screen), [at, end] = composer(lines) ?? [];
  if (at === undefined || lines.slice(end).some((line) => EDITOR.test(line) || SEARCH.test(line))) return null;
  const [mark, ...typed] = cells(raw[at]!).filter(({ char }) => char.trim());
  if (mark!.char === "!") return "draft";
  // blanks somebody typed stand in the place of its grey words
  if (typed.length === 0) return "draft";
  return typed.every(({ dim }) => dim) ? "empty" : screen.includes("\x1b[") ? "draft" : null;
}

export function typed(screen: Screen): string | null {
  const lines = linesOf(withoutDots(screen)), at = composer(lines);
  if (!at) return null;
  const [first = "", ...more] = lines.slice(...at);
  return [cutTo(lines, at[0]) === null ? first : first.slice(0, -1), ...more].join("\n").replace(/^[^!]/, "").trim();
}
/** The same, where that is all of it. */
export const written = (screen: Screen): string | null => { const lines = linesOf(withoutDots(screen)), at = composer(lines)?.[0]; return at === undefined || cutTo(lines, at) !== null ? null : typed(screen); };

/** Whether a recognised list or view covers part of the screen and takes the first Esc. */
export function covers(given: Screen): boolean {
  const screen = withoutDots(given), raw = screen.split(/\r?\n/), lines = linesOf(screen), at = composer(lines);
  if (!at) return /\b(?:esc|q) (?:to )?(?:back|cancel|close|exit|dismiss|skip)\b/i.test(joined(lines.filter(Boolean).slice(-3)));
  const rule = at[0] - 1;
  if (!/^─+$/.test(lines[rule] ?? "")) return false;
  const from = lines.slice(0, rule).findLastIndex((line) => !line) + 1, styled = screen.includes("\x1b[");
  return lines.slice(from, rule).some((line, i) => /^› /.test(line) && (!styled || cells(raw[from + i]!).some(({ inverse }) => inverse)));
}

/** What it wrote for whoever comes back stands right over its line for messages, and in no record: `  ↳ Recap: …`, each further line set in under its words. */
export function recap(terminal: string): string | null {
  const lines = linesOf(terminal), [at] = composer(lines) ?? [];
  if (at === undefined || dialogOn(terminal)) return null;
  const over = lines.slice(0, at).join("\n").replace(/\n─+$/, "").trimEnd();
  const [, first, more = ""] = /(?:^|\n) {2}↳ Recap: (\S.*)((?:\n {11}\S.*)*)$/.exec(over) ?? [];
  return first === undefined ? null : joined([first, ...more.split("\n")].filter(Boolean));
}

const isRule = (line: string | undefined): boolean => /^─+$/.test(line ?? "");
/** Where a line ends of which more rows stand over the first one, as a sign at the edge of the pane tells: it leaves nothing under it. null for any other. */
function cutTo(lines: readonly string[], at: number): number | null {
  const last = lines.findLastIndex(Boolean), end = isRule(lines[at - 1]) && isRule(lines[last]) ? last : last + 1, edge = Bun.stringWidth(lines[at]!);
  return / ↑$/.test(lines[at]!) && lines.every((line) => Bun.stringWidth(line) <= edge) && lines.slice(at + 1, end).every((line) => /^(?: {2}|$)/.test(line)) ? end : null;
}
/** Where the composer begins and ends. */
function composer(lines: readonly string[]): [from: number, to: number] | null {
  const at = lines.findLastIndex((line) => /^[›»!](?: |$)/.test(line));
  if (at < 0) return null;
  const cut = cutTo(lines, at);
  if (cut !== null) return [at, cut];
  // without rules an empty row may be somebody's: only the last one stands over the line with the model
  const last = lines.findLastIndex(Boolean), end = isRule(lines[at - 1]) ? lines.findIndex((line, row) => row > at && isRule(line)) : lines.findLastIndex((line, row) => row > at && row < last && !line);
  const under = end < 0 ? [] : lines.slice(end + 1).filter(Boolean);
  // a list of Codex's has its keys there, and nothing of its own begins at the edge between a line and its end
  if (under.length === 0 || under.length > 5 || lines.slice(at + 1, end).some((line) => /^\S/.test(line)) || KEYS.test(joined(under)) || under.some((line) => /\b(?:esc|q) (?:to )?(?:back|cancel|close|exit|dismiss|skip)\b|│/.test(line))) return null;
  return [at, end];
}

/** What stands between "Queued follow-up inputs" and its line for messages. */
export function waiting(screen: Screen): string[] {
  const lines = linesOf(withoutDots(screen)), at = composer(lines)?.[0] ?? 0, head = lines.slice(0, at).lastIndexOf("• Queued follow-up inputs");
  return head < 0 ? [] : lines.slice(head + 1, at).flatMap((line) => /^ {2}↳ (\S.*)/.exec(line)?.[1] ?? []);
}

/** Right over the line for messages while somebody looks further up. */
const UP = /^ +↓ Back to bottom · esc *\n(?:[ ─]*\n)*[›»!] (?![\s\S]*\n[›»!] )/m;
/** Its name stands over a conversation where that begins, and over the card that /status draws in the midst of one: this one has such rows. */
const BEGINS = /^ *>_ OpenAI Codex \(v\d[^)]*\)$/, CARD = /^ *(?:Visit https:\/\/chatgpt\.com\/|(?:Model|Directory|Token usage|Context window): )/;
/** Its rows, with nothing where such a card begins, and with each warning in one row however the terminal has wrapped it. */
function rowsOf(terminal: string): string[] {
  const lines = linesOf(withoutDots(terminal));
  for (const [at, line] of lines.entries()) {
    if (BEGINS.test(line)) {
      const next = lines.findIndex((other, row) => row > at && (BEGINS.test(other) || /^[›»!](?: |$)/.test(other)));
      if (lines.slice(at + 1, next < 0 ? undefined : next).some((row) => CARD.test(row))) lines[at] = "";
    } else if (/^ *⚠ /.test(line)) for (let row = at + 1; /^ {2}\S/.test(lines[row] ?? ""); row++) [lines[at], lines[row]] = [`${lines[at]} ${lines[row]!.trim()}`, ""];
  }
  return lines;
}

/** What went wrong at its start is to be read, but not how much of the allowance is left, nor that there is something to look at. */
export function unsaid(terminal: string): string | null {
  const lines = rowsOf(terminal), at = UP.test(terminal) ? undefined : composer(lines)?.[0];
  // its own line is the one that is let pass there, whatever stands in it: with a command in it what somebody said once was let pass instead
  return at === undefined ? null : unsaidUnder(lines.with(at, "›").join("\n"), BEGINS, /^ *(?:[›»!](?! *\/)(?: |$)|■|⚠(?! \d|.*\b(?:limit|left)\b))/);
}
export function since(terminal: string): string | null {
  const lines = rowsOf(terminal), at = lines.findLastIndex((line) => BEGINS.test(line));
  return at < 0 ? null : lines.slice(at).join("\n");
}

export const WORKS = /^[•◦] .+ • esc to interrupt\)/;
/** What a tool printed stands under its call behind a `└`, which may be above the terminal, and a quote behind a `>`. */
export function said(terminal: string): string {
  const lines = linesOf(terminal), writes = lines.some((line) => WORKS.test(line));
  let printed = true;
  return lines.filter((line) => {
    printed = /^ {2,}└ /.test(line) || (printed && /^(?: {4}|$)/.test(line));
    return !printed && !(writes && /^ {2,}> /.test(line));
  }).join("\n");
}

/** "1 background terminal running · /ps to view · /stop to close" stands over the line for messages. */
export const leaves = (terminal: string): boolean => /^ {2}[1-9]\d* background terminals?\b/m.test(terminal);

/** A card of /status hides what came last as well, where none of what is said begins in sight: that stands at the edge. */
export function isUp(terminal: string): boolean {
  if (UP.test(terminal)) return true;
  const lines = linesOf(withoutDots(terminal)), over = lines.slice(0, composer(lines)?.[0] ?? 0).filter((line) => line && !/^─+$/.test(line));
  return over.every((line) => line.startsWith(" ")) && over.filter((line) => CARD.test(line)).length > (over.some((line) => BEGINS.test(line)) ? 0 : 1);
}

/**
 * A side chat has a row of tabs over it, or other words in its empty line for messages, or says so in the last row. Where
 * there is room it stands beside the conversation, behind a line.
 */
const SIDE = /^ \S[^│\n]* × +\+(?: +›)? *$|^› Ask a follow-up question *$(?![\s\S]*\n[›»!] )|^ {2}(?:[^│\n]* · )?Side (?:from main thread|\d+\/\d+ from main)(?: · [^│\n]*)?\s*$(?![\s\S])/m;
export const isBeside = (terminal: string): boolean => SIDE.test(terminal);
