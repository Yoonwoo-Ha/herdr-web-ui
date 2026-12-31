import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, type Cell, cells, dedented, isNamed, joined, linesOf, numbered, paragraphs, placed, type Row, SENDS, showsText, UNREADABLE, unsaidUnder } from "../screen.ts";

const TOP = /^ ?╭─+╮$/, END = /^ ?╰─+╯$/;
/** What may stand under a dialog. */
const UNDER = /^ ?Press Ctrl\+[A-Z] /;
/** In the place of lines that have no room. */
const HIDDEN = /^\.\.\. (?:(?:first|last) )?\d+ (?:lines? )?hidden \(.+\) \.\.\.$/;

const WIDE = /^─{8,}$/;

/** The lowest thing on the screen, where that is a box: its rows without its sides, and the same with their colours. `low`: its top is out of sight. */
interface Box { rows: string[]; raw: Cell[][]; columns: number; low: boolean }
function boxOn(screen: Screen): Box | null {
  // where somebody has it fill the terminal, its bar stands beside
  const lines = linesOf(screen).map((line) => line.replace(/(?<=[│╮╯])█$/, "")), end = lines.findLastIndex((line) => END.test(line));
  // somebody may have it leave its line there, which takes nothing meanwhile
  const rule = lines.findIndex((line, at) => at > end && WIDE.test(line));
  if (end < 0 || lines.slice(end + 1, rule < 0 ? undefined : rule).some((line) => line && !UNDER.test(line))) return null;
  const left = lines[end]!.indexOf("╰"), top = lines.findLastIndex((line, at) => at < end && TOP.test(line) && line.indexOf("╭") === left && Bun.stringWidth(line) === Bun.stringWidth(lines[end]!));
  const within = lines.slice(top + 1, end), raw = screen.split(/\r?\n/).slice(top + 1, end);
  if (within.length === 0 || !within.every((line) => line[left] === "│" && line.endsWith("│"))) return null;
  return { rows: within.map((line) => line.slice(left + 2, -2).trimEnd()), raw: raw.map((line) => { const row = cells(line); return row.slice(left + 2, row.findLastIndex(({ char }) => char === "│") - 1); }), columns: Bun.stringWidth(lines[end]!) - left - 4, low: top < 0 };
}

interface Dialog {
  asked: Asked;
  /** Which row the pointer is on. */
  cursor: number;
  ticks: boolean[];
  /** The row for own words, and what stands there; null where there is none. */
  write: number | null;
  own: string[];
  /** The one that hands in several. */
  done: number | null;
  /** What tells this page from the next one. */
  page: string;
}
const PLAIN = { ticks: [], write: null, own: [], done: null, page: "" };

/** Its answers stand under all else, with a number each: a tap on that takes one. A list may say with ▲ and ▼ that it has more than three. */
const POINTER = /^● (?:\d\. | Done$)/;
interface List { from: number; cursor: number; rows: Row[]; done: boolean }
function listIn(rows: readonly string[], end: number): List | "scrolled" | null {
  const from = rows.findLastIndex((line, at) => at < end && /^[● ] 1\. /.test(line)), own = rows.slice(0, end), pointers = own.flatMap((line, at) => POINTER.test(line) ? [at] : []);
  if (own.some((line) => line === "▲" || line === "▼")) return "scrolled";
  if (from < 0 || pointers.length !== 1 || pointers[0]! < from) return null;
  const last = own.findLastIndex((line) => /^[● ] {2}Done$/.test(line)), done = last > from, block = own.slice(from, done ? last : end).map((line) => line.replace(/^●/, " "));
  while (block.at(-1) === "") block.pop();
  const found = numbered(block), cursor = done && pointers[0] === last ? found?.length ?? -1 : found?.findIndex(({ at }) => at === pointers[0]! - from) ?? -1;
  return found && found.length <= 9 && cursor >= 0 ? { from, rows: found, cursor, done } : null;
}

const id = (at: number): string => String(at + 1);
const trimmed = (rows: readonly string[]): string[] => rows.slice(rows.findIndex(Boolean) < 0 ? rows.length : rows.findIndex(Boolean), rows.findLastIndex(Boolean) + 1);
/** Paragraphs of the program's own, with the lists in them. */
const prose = (rows: readonly string[], columns: number): string => asProse(paragraphs(rows), columns).replace(/\n{3,}/g, "\n\n").trim();
/** As a terminal wrapped it: a row goes on in the next one where the first word of that had no room. */
function unwrapped(rows: readonly string[], columns: number, begins: (row: string) => boolean = () => false): string[] {
  const whole: string[] = [];
  let last = "";
  for (const row of rows) {
    const word = row.trimStart().split(" ")[0]!, width = Bun.stringWidth(last), parted = width >= columns && Bun.stringWidth(last.trimStart().split(" ").at(-1)! + word) > columns;
    if (whole.length > 0 && last && word && !begins(row) && width + 1 + Bun.stringWidth(word) > columns) whole.push(`${whole.pop()!}${parted ? "" : " "}${row.trimStart()}`);
    else whole.push(row);
    last = row;
  }
  return whole;
}

/** The answers to whether it may use a tool: a narrow pane has no room for all of one. */
const ANSWERS = ["Allow once", "Allow for this session", "Allow for all future sessions", "Allow this command for all future sessions", "Allow for this file in all future sessions", "Allow tool for this session", "Allow all server tools for this session", "Allow tool for all future sessions", "Modify with external editor", "No, suggest changes (esc)"];
/** One for ever names the file that keeps it. */
function answersOf(rows: readonly Row[]): Asked["options"] | null {
  const options = rows.map(({ label, more }, at) => {
    const known = label.endsWith("…") ? ANSWERS.filter((one) => one.startsWith(label.slice(0, -1).trimEnd())) : ANSWERS.filter((one) => label === one || label.startsWith(`${one} ~/`)), [whole] = known;
    return known.length === 1 && more.length === 0 ? { id: id(at), label: whole!, detail: label.length > whole!.length ? label.slice(whole!.length).trim() : null } : null;
  });
  return options.every((option) => option !== null) ? options : null;
}

const ASKS = /^(?:Allow execution of |Apply this change\?|Do you want to proceed\?)/;
/** Whether it may run a command, change a file or use another tool: what for stands in the first rows, or under a title of its own. */
function approval({ rows, raw, columns, low }: Box): Dialog | null {
  const list = listIn(rows, rows.length), titled = rows[0]!.startsWith("Action Required"), [, name, about] = titled ? [] : /^\? (\S+?)(?: +(.*))?$/.exec(rows[0]!) ?? [];
  if (!list || list === "scrolled" || (!titled && !name && !low)) return null;
  const head = rows.slice(0, list.from), asks = head.findLastIndex((line) => ASKS.test(line)), options = answersOf(list.rows);
  const [, n, all] = / ?(\d+) of (\d+)$/.exec(rows[0]!) ?? [], what = about?.replace(/ *\d+ of \d+$/, "") ?? "";
  if (asks < 0 || !options) return null;
  const [text] = /^.*?\?(?=$| )/.exec(joined(head.slice(asks))) ?? [];
  if (!text) return null;
  const on = (about: string, more: Partial<Pick<Asked, "command" | "cut">> = {}): Dialog => ({ ...PLAIN, cursor: list.cursor, asked: { text, about: about || null, ...more, ...placed(Number(n), Number(all)), many: false, write: false, options } });

  if (titled) {
    const first = head.findIndex((line, at) => at > 0 && line), tool = head[first]?.replace(/^\?\s+/, "") ?? "", body = trimmed(head.slice(first + 1, asks));
    if (first < 0 || !/^\?\s/.test(head[first]!)) return null;
    // what it is given stands there only as far as the row goes, and in whole after a key: the record has it
    if (text.startsWith("Allow execution of MCP tool ")) {
      const [, given] = /^.*? \(.+? MCP Server\) [^ (]+\((.*)$/.exec(tool) ?? [];
      return given === undefined ? { ...on(""), asked: UNREADABLE } : given === ")" ? on("") : on(given.replace(/…$|\)$/, ""), { cut: true });
    }
    // its name is bold, and behind it stands what it is about, which the rows under it say in whole where they do
    const bold = raw[first]!.filter(({ bold }) => bold).map(({ char }) => char).join("").trim(), hides = body.some((line) => HIDDEN.test(line));
    return on([tool.endsWith("…") && body.length > 0 && bold && tool.startsWith(bold) ? bold : tool, unwrapped(body.filter((line) => !HIDDEN.test(line)), columns).join("\n")].filter(Boolean).join("\n\n"), hides ? { cut: true } : {});
  }

  const from = head.findIndex((line) => TOP.test(line)), to = head.findIndex((line, at) => at > from && END.test(line));
  if (from < 0 || to < 0 || to > asks) return null;
  const inner = head.slice(from + 1, to).map((line) => line.replace(/^│ /, "").replace(/ *│$/, "")), shown = inner.filter((line) => !HIDDEN.test(line)), cut = shown.length < inner.length;
  const warns = unwrapped(trimmed(head.slice(to + 1, asks)), columns).join("\n");
  if (text.startsWith("Allow execution of ")) {
    const command = unwrapped(shown, columns - 6).join("\n");
    return on([warns, command].filter(Boolean).join("\n\n"), { ...warns && !cut && { command }, ...cut && { cut } });
  }
  // a row of a file has its number, and one that goes on has none
  const file = /^(?:Writing to |Create )?(.+?)(?:: .*)?$/.exec(what)?.[1] ?? "", whole = unwrapped(shown, columns - 4, (row) => /^ *\d+ /.test(row));
  return on([warns, [file, whole.join("\n")].filter(Boolean).join("\n")].filter(Boolean).join("\n\n"), cut || !file || file.endsWith("…") ? { cut: true } : {});
}

/** The grey of the keys, in which it also writes what might stand in an empty line. Without colours only the words tell. */
const greyOf = (row: readonly Cell[] | undefined): string => row?.findLast(({ char }) => char.trim())?.color ?? "";
const EMPTY = /^(?:Enter your response|Enter a custom value|Type your feedback\.\.\.|Type your message or .*|Type your shell command|Press '(?:Esc' for NORMAL|i' for INSERT) mode\.)$/;
const isHint = (rows: readonly (readonly Cell[])[], grey: string): boolean =>
  grey ? rows.flat().every(({ char, color, inverse }) => !char.trim() || inverse || color === grey) : EMPTY.test(joined(rows.map((row) => row.map(({ char }) => char).join(""))));

/** What its model asks, one question on a page, and the look at all answers behind the last. */
function questions({ rows, raw, columns }: Box): Dialog | null {
  const foot = rows.findLastIndex((line) => /^Enter to (?:select|submit)\b/.test(line)), keys = joined(rows.slice(foot)), grey = greyOf(raw[foot]);
  if (foot < 0 || !keys.endsWith("Esc to cancel")) return null;
  // above several stand their names, that of this one bold
  const tabs = rows.findIndex(Boolean) < 0 ? -1 : rows.findIndex((line, at) => at > 0 && Boolean(line)), named = rows[tabs]!.startsWith("← "), under = named ? rows.indexOf("", tabs) : tabs - 1, row = named ? raw.slice(tabs, under).flat() : [], shown = row.findIndex(({ bold, char }) => bold && char.trim());
  if (named && (shown < 0 || under < 0)) return null;
  const bars = (part: readonly Cell[]): number => part.filter(({ char }) => char === "│").length, at = bars(row.slice(0, shown)) + 1, all = bars(row), topic = row.slice(shown, row.findIndex(({ bold }, index) => index > shown && !bold)).map(({ char }) => char).join("").trim();
  const place = named ? { ...placed(at, all), ...at > 1 && { back: "shift+tab" } } : {}, page = named ? String(at) : "", body = rows.slice(under + 1, foot);
  if (named && at > all) return joined(body).startsWith("Review your answers:")
    ? { ...PLAIN, cursor: 0, page: "review", asked: { ...SENDS, about: trimmed(body.slice(body.findIndex(Boolean) + 1)).join("\n").replace(/\n {2,}/g, " ") || null, back: "shift+tab", options: [{ id: "1", label: "Submit answers", detail: null }] } } : null;
  if (body.some((line) => HIDDEN.test(line))) return { ...PLAIN, cursor: 0, asked: UNREADABLE };
  const list = listIn(body, body.length), asked = (text: readonly string[]): Pick<Asked, "text" | "about" | "prose"> & typeof place => ({ text: prose(text, columns - 4), about: null, prose: true, ...named && { topic }, ...place });
  if (list === "scrolled") return { ...PLAIN, cursor: 0, asked: UNREADABLE };
  const wordsIn = (from: number, to: number, indent: number): string[] => isHint(raw.slice(under + 1 + from, under + 1 + to).map((row) => row.slice(indent)), grey) ? [] : trimmed(body.slice(from, to).map((line) => line.slice(indent).replace(/ ✓$/, "")));
  if (!list) {
    const line = body.findLastIndex((line) => line.startsWith("> ")), own = line < 0 ? [] : wordsIn(line, body.length, 2);
    return line <= 0 ? null : { ...PLAIN, cursor: 0, write: 0, own, page, asked: { ...asked(body.slice(0, line)), many: false, write: true, ...own.length > 0 && named && { given: { options: [], text: joined(own) } }, options: [] } };
  }
  const many = list.done, head = trimmed(body.slice(0, list.from)), labels = list.rows.map(({ label }) => label), write = labels.length - 1, choices = write - Number(many && write > 1);
  if (many && head.at(-1) === "(Select all that apply)") head.pop();
  if (head.length === 0 || choices < 1 || (many && (!labels.every((label) => /^\[[ x]\]/.test(label)) || (write > 1 && !labels[write - 1]!.endsWith(" All of the above"))))) return null;
  const starts = list.from + list.rows[write]!.at, stop = many ? body.findLastIndex((line) => /^[● ] {2}Done$/.test(line)) : body.length, own = wordsIn(starts, stop, many ? 9 : 6);
  const ticks = labels.map((label) => many ? label.startsWith("[x]") : / ✓$/.test(label)), given = ticks.slice(0, choices).flatMap((tick, at) => tick ? [id(at)] : []);
  return {
    cursor: list.cursor, ticks, write, own, done: many ? labels.length : null, page,
    asked: {
      ...asked(head), many, write: true, ...named && (given.length > 0 || own.length > 0) && { given: { options: given, text: joined(own) || null } },
      options: list.rows.slice(0, choices).map(({ label, more }, at) => ({ id: id(at), label: label.replace(/^\[[ x]\]/, "").replace(/ ✓$/, "").trim(), detail: joined(more, columns - 9) || null })),
    },
  };
}

/** Whether to begin with what it planned: own words send it back to that. */
function plan({ rows, raw, columns }: Box): Dialog | null {
  const foot = rows.findLastIndex((line) => line.startsWith("Enter to ")), list = foot < 0 ? null : listIn(rows, foot);
  if (!list || list === "scrolled" || list.rows.length !== 3 || !list.rows.slice(0, 2).every(({ label }) => /^ ?Yes, (?:automatically|manually) accept edits$/.test(label))) return null;
  const head = trimmed(rows.slice(1, list.from)), said = head.filter((line) => !HIDDEN.test(line)), starts = rows.findLastIndex((line) => /^[● ] 3\. /.test(line)), own = isHint(raw.slice(starts, foot).map((row) => row.slice(6)), greyOf(raw[foot])) ? [] : trimmed(rows.slice(starts, foot).map((line) => line.slice(6)));
  return {
    ...PLAIN, cursor: list.cursor, write: 2, own,
    asked: { text: rows[0]!, about: prose(said, columns - 4) || null, plan: true, ...said.length < head.length && { cut: true }, many: false, write: true, options: list.rows.slice(0, 2).map(({ label, more }, at) => ({ id: id(at), label: label.trim(), detail: joined(more, columns - 9) || null })) },
  };
}

const READS = "It may read them for as long as it runs";
/** A box with room at its top: about a folder it does not know, and files that a message names outside of it: its yes to these counts until it ends, which it does not say. */
function access({ rows, columns }: Box): Dialog | null {
  const inner = dedented(rows.filter(Boolean)).split("\n"), body = rows.map((line) => line ? inner.shift()! : ""), foot = body.findLastIndex((line) => line.startsWith("Enter to select")), list = listIn(body, foot < 0 ? body.length : foot);
  if (!list || list === "scrolled") return null;
  const [first, ...rest] = paragraphs(body.slice(0, list.from)), title = joined(first ?? [], columns), options = list.rows.map(({ label, more }, at) => ({ id: id(at), label: joined([label, ...more]), detail: null })), on = { ...PLAIN, cursor: list.cursor };
  if (title === "Do you trust the files in this folder?") return { ...on, asked: { text: title, about: prose(rest.flatMap((part) => [...part, ""]), columns) || null, many: false, write: false, options } };
  const asks = joined(rest.at(-1) ?? [], columns);
  return /^The following files are outside your workspace:$/.test(title) && /^Do you want to allow this read\?$/.test(asks) ? { ...on, asked: { text: asks, ours: [READS], about: [title, ...rest.slice(0, -1).map((part) => prose(part, columns))].join("\n\n"), many: false, write: false, options: options.map((one) => one.label === "Yes" ? { ...one, detail: READS } : one) } } : null;
}

function dialogOn(screen: Screen): Dialog | null {
  const box = boxOn(screen);
  if (!box) return null;
  const first = box.rows[0]!, asks = /^(?:\? |Action Required(?:$| )|Answer Questions(?:$| )|Ready to start implementation\?$)/.test(first);
  // of one that is higher than the pane the command may be there all the same. Of any other only that it waits can be told
  if (box.low) return (box.rows.some((line) => TOP.test(line)) ? approval(box) : null) ?? (box.rows.some((line) => POINTER.test(line)) ? { ...PLAIN, cursor: 0, asked: UNREADABLE } : null);
  const read = /^(?:\? |Action)/.test(first) ? approval(box) : first.startsWith("Answer") ? questions(box) : asks ? plan(box) : first === "" ? access(box) : null;
  return read ?? (asks ? { ...PLAIN, cursor: 0, asked: UNREADABLE } : null);
}

export const question = (screen: Screen): Asked | null => dialogOn(screen)?.asked ?? null;

/** What stands in its place there for long words. */
const isPasted = (own: string, text: string): boolean => { const [, count, what] = /^\[Pasted Text: (\d+) (lines|chars)(?: #\d+)?\]$/.exec(own) ?? []; return Number(count) === (what === "lines" ? text.split("\n").length : text.length); };
/** Its line for own words has three rows, and shows the end of longer ones. */
const holds = (own: readonly string[], text: string): boolean => showsText(own, text) || isPasted(joined(own), text) || (own.length === 3 && text.replace(/\s+/g, "").endsWith(own.join("").replace(/\s+/g, "")));

export function press(screen: Screen, { options, text, over }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog || dialog.asked.options.length + Number(dialog.asked.write) === 0) return null;
  const { asked, cursor, ticks, write, own, done, page } = dialog, at = JSON.stringify([page, cursor, ticks, own]), chosen = options.map((one) => asked.options.findIndex((option) => option.id === one));
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;
  if (asked.sends) return { at, key: "enter", last: true };
  const writes = write !== null && cursor === write, number = (row: number, last?: true): Press => ({ at, key: String(row + 1), ...last && { last } });
  const clears = own.length > 0 && over?.text ? showsText(own, over.text) : false;
  const other = asked.many ? ticks.slice(0, asked.options.length).findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  // there a number is one of the words
  if (writes && asked.options.length > 0 && (other >= 0 || !text)) return own.length > 0 && !clears ? null : clears ? { at, key: "ctrl+u" } : { at, key: "up" };
  if (other >= 0) return number(other);
  if (text) return !writes ? own.length > 0 && !clears && !holds(own, text) ? null : number(write!) : own.length === 0 ? { at, text } : holds(own, text) ? { at, key: "enter", last: true } : clears ? { at, key: "ctrl+u" } : null;
  // words that somebody left there would go with the others
  return asked.many ? own.length > 0 ? null : number(done!, true) : number(chosen[0]!, true);
}

/** What it does without a question, over the line to write on, and how to change that. */
const MODE = /^ (?:(?:auto-accept edits |plan )?\S+ to (?:accept edits|plan|manual)|YOLO \S+)(?: |$)|^ {1,2}shell mode enabled \(esc to disable\)/;

/** Whether a command that waits for words has the keys. */
const isAway = (lines: readonly string[]): boolean => lines.some((line) => /\(\S+ to unfocus\) │$/.test(line));

/** Where the line to write on stands. */
interface Line { sign: string; rows: string[]; raw: Cell[][]; /** The rows over it: what it does now, and its mode. */ over: string[]; grey: string }
/**
 * It stands on a ground of its own, between two halves of a row, or two whole ones where there are few colours, or two
 * rules where there are none. So does what somebody said: only that over it stands its mode is this one's, or that it works.
 */
function lineOn(screen: Screen): Line | null {
  const lines = linesOf(screen), raw = screen.split(/\r?\n/), ground = (at: number): string => cells(raw[at] ?? "")[0]?.back ?? "";
  let end = lines.findLastIndex((line) => /^▀{8,}$/.test(line)), top = lines.findLastIndex((line, at) => at < end && /^▄{8,}$/.test(line));
  if (end < 0) {
    end = lines.findLastIndex((_, at) => ground(at) !== "" && !lines[at]);
    top = lines.findLastIndex((_, at) => at < end && ground(at) !== ground(end)) + 1;
    if (end < 0 || lines[top]) [end, top] = [lines.findLastIndex((line) => WIDE.test(line)), 0];
    if (WIDE.test(lines[end] ?? "")) top = lines.findLastIndex((line, at) => at < end && WIDE.test(line));
  }
  // what somebody types goes to a command that waits for it
  if (isAway(lines)) return null;
  const [head, sign] = /^ ([>*!]|\(r:\))(?: |$)/.exec(lines[top + 1] ?? "") ?? [];
  // a list of its own may stand under it, but no dialog
  if (top < 0 || end <= top + 1 || !sign || lines.slice(end + 1).some((line) => /^ ?[╭╰│]/.test(line))) return null;
  const rule = lines.findLastIndex((line, at) => at < top && at >= top - 5 && WIDE.test(line)), modes = rule < 0 ? -1 : rule + 1 + lines.slice(rule + 1, top).findIndex((line) => MODE.test(line)), known = modes > rule && rule >= 0;
  // somebody can have it leave all of that out, and then its cursor tells, or the row over it
  const own = raw.slice(top + 1, end).map(cells), says = lines[top - 1] ?? "";
  if (!known && !own.flat().some(({ inverse }) => inverse) && !/(?:^|\s)press tab twice for more$|\(esc to c/.test(says)) return null;
  return { sign, rows: lines.slice(top + 1, end).map((line) => line.slice(head!.length)), raw: own.map((row) => row.slice(head!.length)), over: lines.slice(Math.max(0, top - 14), top), grey: known ? greyOf(cells(raw[modes]!)) : greyOf(cells(raw[top - 1] ?? "")) };
}

/** Of a longer draft its line shows ten rows, and nothing says so. */
const ROWS = 10;
/** What stands in its line, as far as it is in sight; null where that is not on the screen, or it is one for the shell or to look for an earlier message: Esc closes either. */
export function typed(screen: Screen): string | null {
  const line = lineOn(screen);
  if (!line || !/^[>*]$/.test(line.sign)) return null;
  return EMPTY.test(joined(line.rows)) && isHint(line.raw, line.grey) ? "" : line.rows.join("\n").trimEnd();
}
/** The same, where that is all of it. */
export const written = (screen: Screen): string | null => (lineOn(screen)?.rows.length ?? 0) >= ROWS ? null : typed(screen);
export function input(screen: Screen): "empty" | "draft" | null {
  if (dialogOn(screen)) return null;
  const line = lineOn(screen), text = written(screen);
  return text === null ? line && /^[>*]$/.test(line.sign) ? "draft" : null : text ? "draft" : "empty";
}

/** The row in which it says that it works, over that of its mode. A long word on what it does may push the end of that out. */
export const WORKS = /\(esc to c(?:ancel, (?:\d+[hms] ?)+\)|[a-z]*(?:, [\dhms ]*)?$)/;
/** Esc stops it, and says no where it asks; at rest a second one goes back to an earlier message, and it ends Gemini at the question about a folder. */
export function stop(screen: Screen): string | null {
  const dialog = dialogOn(screen);
  if (dialog) return /^Do you trust /.test(dialog.asked.text) ? null : "esc";
  if (isAway(linesOf(screen))) return "shift+tab esc";
  return lineOn(screen)?.over.some((line) => WORKS.test(line) || /^ ?! Shell awaiting input /.test(line)) ? "esc" : null;
}

/** Without the sign that turns, and for how long it works. */
export const steady = (screen: Screen): Screen => linesOf(screen).map((line) => WORKS.test(line) ? line.replace(/^ *\S/, "").replace(/\d+[hms]\b/g, "") : line).join("\n");

/** It shows the first three of what waits, and how many more there are. */
export function queued(screen: Screen): number {
  const over = lineOn(screen)?.over ?? [], from = over.findLastIndex((line) => /^ {2}Queued \(press ↑ to edit\):$/.test(line)), rest = over.slice(from + 1), those = rest.slice(0, rest.findIndex((line) => !/^ {4}\S/.test(line)));
  return from < 0 ? 0 : those.reduce((sum, line) => sum + Number(/^ {4}\.\.\. \(\+(\d+) more\)$/.exec(line)?.[1] ?? 1), 0);
}

/** `Agent.takes`. The chosen row alone has a ground. One that it has by any name runs by that, whatever row is chosen: the list shows its first name only. A path opens none, but a foot of somebody's own may look like one. */
export function takes(screen: Screen, name: string, isWhole: boolean): number | null {
  if (isWhole || name.includes("/") || !covers(screen)) return null;
  const rows = screen.split(/\r?\n/).slice(linesOf(screen).findLastIndex((line) => /^▀{8,}$/.test(line)) + 1).map(cells), chosen = rows.find((row) => row.some(({ char, back }) => char.trim() && back)) ?? rows[0]!;
  return Number(isNamed(/^ *(\S*)/.exec(chosen.map(({ char }) => char).join(""))![1]!, name, false));
}
/** Whether a list stands under its line, which takes the key that stops it first. */
export const covers = (screen: Screen): boolean => { const lines = linesOf(screen), end = lines.findLastIndex((line) => /^▀{8,}$/.test(line)); return end >= 0 && /^ \S.* {2,}\S/.test(lines[end + 1] ?? "") && !/^ workspace /.test(lines[end + 1]!); };

/** Its name stands over a new conversation; a command is no word to the model. */
export const unsaid = (terminal: string): string | null => {
  const SAID = /^ ?(?:[>*!]|\(r:\)) (?!\/)/, under = unsaidUnder(terminal, /^(?: ▝▜▄ {5})? *Gemini CLI v\d[\w.-]*$/, SAID), lines = linesOf(under ?? "");
  // its own line is gone while it asks something, and has nothing under it that says that it works: then the one that is left is somebody's
  const after = lines.slice(lines.findLastIndex((line) => SAID.test(line)) + 1), isTheirs = after.length < lines.length && after.some((line) => /^ ?[╭╰│]/.test(line) || WORKS.test(line));
  return under !== null && !isTheirs && !/^ ?(?:✦|\$) /m.test(under) ? under : null;
};
/** It counts the commands that it left running beside its mode. */
export const leaves = (terminal: string): boolean => /^ .*(?:^| {2,}|· )[1-9]\d* Background process(?:es)?(?:$| ·)/m.test(terminal);
