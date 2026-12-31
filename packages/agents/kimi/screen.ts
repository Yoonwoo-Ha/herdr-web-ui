import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, beginsText, type Cell, cells, dedented, joined, linesOf, paragraphs, placed, SENDS, showsText, tabsIn, UNREADABLE } from "../screen.ts";

/**
 * Kimi puts a dialog in the place of its line for messages: between two rules as wide as the pane, with nothing under it but
 * its status. In its full screen, which is its usual one since 2.11, what a dialog is about scrolls by itself, beside a bar.
 */
interface Frame { rows: string[]; cells: Cell[][]; /** What stands over it. */ over: string[]; width: number }
const RULE = /^ ?─{8,}$/;

function frameOn(screen: Screen): Frame | null {
  const lines = linesOf(screen), raw = screen.split(/\r?\n/), end = lines.findLastIndex((line) => RULE.test(line)), top = lines.findLastIndex((line, at) => at < end && line === lines[end]);
  if (top < 0 || lines.slice(end + 1).filter(Boolean).length > 2 || composerOn(screen)) return null;
  const edge = lines[end]!.search(/─/), width = lines[end]!.length - edge;
  return { rows: lines.slice(top + 1, end).map((line) => line.slice(edge)), cells: raw.slice(top + 1, end).map((line) => cells(line).slice(edge)), over: lines.slice(0, top), width };
}

interface Dialog {
  asked: Asked;
  /** The row the pointer is at. */
  cursor: number;
  /** The key of each answer; without these the pointer goes there. */
  keys?: string[];
  /** The key that opens the line for own words. */
  write?: string;
  /** Own words, while they are being written. */
  own: string | null;
  /** The answers that are ticked, where several may be. */
  ticks?: boolean[];
  /** Own words that it has beside those, and whether they count. */
  had?: { words: string; taken: boolean } | null;
  /** Without an answer it goes on by this key. */
  skips?: boolean;
  /** Which of several it is. */
  page: string;
}

const options = (labels: readonly string[], details: readonly (string | null)[] = []): Asked["options"] => labels.map((label, at) => ({ id: String(at + 1), label, detail: details[at] || null }));
/** A row that had no more room ends in dots. */
const isShort = (row: string, width: number): boolean => row.endsWith("...") && Bun.stringWidth(row) >= width - 5;
const whole = (row: string, width: number): string => isShort(row, width) ? `${row.slice(0, -3).trimEnd()}…` : row;

/** The rows without the bar beside those that scroll; null where there is none. */
function unbarred(rows: readonly string[], width: number): string[] | null {
  // it stands in the last column, or right behind that
  const isBeside = (row: string): boolean => /[┃│]$/.test(row) && Bun.stringWidth(row) >= width, from = rows.findIndex(isBeside), to = rows.findLastIndex(isBeside);
  return from < 0 || !rows.slice(from, to + 1).every(isBeside) ? null : rows.map((row, at) => at < from || at > to ? row : row.slice(0, -1).trimEnd());
}

/** Its own words for what it asks: null where there is no dialog, `UNREADABLE` where one is there that this cannot read. */
function dialogOn(screen: Screen): Dialog | null | typeof UNREADABLE {
  // too low for the folder it asks about it says only that
  if (/^ Trust this (?:project|folder)\?\n+ Enlarge terminal to review sources\./m.test(linesOf(screen).join("\n"))) return UNREADABLE;
  const frame = frameOn(screen), [title = ""] = frame?.rows ?? [];
  if (!frame) return null;
  if (/^ {2}▶ \S.*\?(?: {2}|$)/.test(title)) return approval(frame) ?? UNREADABLE;
  if (title === " question") return form(frame) ?? UNREADABLE;
  if (/^ (?:Trust this (?:project|folder)|Start .*)\?$/.test(title)) return choice(frame) ?? UNREADABLE;
  // what was sent after a long while waits for this one
  return /^ This session has been idle for /.test(title) ? UNREADABLE : null;
}

const FEEDBACK = /^(Reject with feedback|Revise)(?: {2} *(.*))?$/;

/** Whether a tool may be used, or how to go on with a plan: the number of an answer takes it. */
function approval({ rows: drawn, cells: drawnCells, over, width }: Frame): Dialog | null {
  const rows = unbarred(drawn, width) ?? drawn, scrolls = rows !== drawn, hint = rows.findLast(Boolean) ?? "", writes = /^ {2}Type feedback · /.test(hint);
  const start = rows.findLastIndex((row) => /^ {2}[▶ ] 1\. /.test(row)), stop = rows.indexOf("", start), labels: string[] = [], details: string[][] = [];
  if (start < 0 || stop < 0 || (!writes && !/^ {2}↑\/↓ select · 1/.test(hint))) return null;
  let cursor = -1;
  for (const row of rows.slice(start, stop)) {
    const [, pointer, number, label] = /^ {2}([▶ ]) (\d)\. (\S.*)$/.exec(row) ?? [];
    if (label !== undefined && Number(number) === labels.length + 1) {
      if (pointer === "▶") cursor = labels.length;
      labels.push(whole(label, width - 5));
      details.push([]);
    } else if (/^ {7}\S/.test(row)) details.at(-1)?.push(row); else return null;
  }
  const [, last, words = ""] = FEEDBACK.exec(labels.at(-1) ?? "") ?? [];
  if (!last || cursor < 0 || writes !== (writes && cursor === labels.length - 1)) return null;

  const title = /^ {2}▶ (.*?\?)(?: {2}|$)/.exec(rows[0]!)![1]!, plan = title === "Ready to build with this plan?";
  // what it takes for dangerous in a command is its own word on that, which stands in no record
  const isWarning = (row: string): boolean => /^ {2}Dangerous: \S/.test(row), warning = rows.slice(1, start).find(isWarning)?.trim();
  const from = 1 + rows.slice(1, start).findIndex(Boolean), at = from > 0 ? rows.flatMap((row, index) => index >= from && index <= rows.slice(0, start).findLastIndex(Boolean) && !isWarning(row) ? [index] : []) : [];
  const body = at.map((index) => rows[index]!), drew = plan ? planOver(over) : null;
  const cut = plan ? drew?.cut !== false : scrolls || body.length === 0 || body.some((row) => isShort(row, width) || /^ +… \d+ more (?:lines?|changes?) hidden/.test(row));
  // what is left out is told by a line of its own, and before a file it counts the lines
  const told = body.filter((row) => !/^ +… \d+ more /.test(row)).map((row, at) => whole(row, width).slice(2).replace(at === 0 ? /^(?:\+\d+ ?)?(?:-\d+ )?(?=\/|[A-Za-z]:\\|[^+-])/ : /$^/, ""));
  const command = cut || plan ? undefined : commandIn(body, at.map((index) => drawnCells[index]!), width);
  return {
    asked: {
      text: warning ? `${title} ${warning}` : title, about: (plan ? drew?.text : command ? command.about : told.join("\n")) || null, ...command ? { command: command.command } : {}, ...plan ? { plan } : {}, ...cut ? { cut } : {}, many: false, write: true,
      options: options(labels.slice(0, -1), details.map((rows) => joined(rows, width - 7))),
    },
    cursor, keys: labels.map((_, at) => String(at + 1)), write: String(labels.length), own: writes ? words.trim() : null, page: "",
  };
}

/** The plan stands drawn in a box over what it asks, where that has room. */
function planOver(over: readonly string[]): { text: string; cut: boolean } | null {
  const end = over.findLastIndex(Boolean), top = over.findLastIndex((line) => /^ *┌ plan\b.*┐$/.test(line));
  if (!/^ *└─+┘$/.test(over[end] ?? "")) return null;
  const from = Math.max(top + 1, over.slice(0, end).findLastIndex((line) => !/^ *│ .*│$/.test(line)) + 1);
  return { text: over.slice(from, end).map((line) => line.replace(/^ *│ (.*)│$/, "$1").trimEnd()).join("\n"), cut: top < 0 || from !== top + 1 };
}

/** A command goes on under its `$`, each further line of it behind a `·`, and under it is said in grey what for: only the colour tells that from a row that was wrapped. */
function commandIn(body: readonly string[], drawn: readonly Cell[][], width: number): { command: string; about: string } | undefined {
  const at = body.findIndex((row) => /^ {2}\$ /.test(row)), ink = (row: number): string | undefined => drawn[row]?.slice(4).find(({ char }) => char !== " ")?.color;
  if (at < 0 || !ink(at)) return undefined;
  const lines: string[][] = [];
  let row = at;
  for (; row < body.length && (row === at || ink(row) === ink(at) || body[row]!.trim() === "·"); row++) if (row === at || body[row]!.startsWith("  · ") || body[row]!.trim() === "·") lines.push([body[row]!.slice(4)]); else lines.at(-1)!.push(body[row]!.slice(4));
  const command = lines.map((part) => part.length > 1 ? joined(part, width - 4) : part[0]!).join("\n"), rest = [...body.slice(0, at), ...body.slice(row)].map((line) => line.trim());
  return { command, about: [...rest.slice(0, at), command, ...rest.slice(at)].join("\n") };
}

/** Its question tool: a page for each question, and one that hands the answers in. A number takes an answer. */
function form({ rows: drawn, cells: drawnCells, width: all }: Frame): Dialog | null {
  const bare = unbarred(drawn, all), rows = bare ?? drawn, width = bare ? all - 1 : all, hintAt = rows.findLastIndex(Boolean), hint = rows[hintAt]!;
  const tabsAt = 1 + rows.slice(1).findIndex(Boolean), body = rows.slice(tabsAt + 1, hintAt), strip = drawnCells[tabsAt] ?? [];
  // where it has no room for all pages it says so at its ends
  const tabs = /^< | >$/.test(rows[tabsAt]!) ? null : tabsIn(strip), before = tabs?.before ?? 0, back = before > 0 ? { back: "left" } : {}, page = `${before} ${joined(body)}`;
  if (body.some((row) => row === " Review your answer before submit") || /^ {2}↑↓ select {2}1\/2 choose/.test(hint)) {
    const from = body.findIndex((row) => /^ {2}Q {2}/.test(row)), to = body.findIndex((row) => /^ Ready to submit your answers\?$/.test(row)), parts: string[][] = [];
    for (const row of body.slice(Math.max(from, 0), to < 0 ? undefined : to).filter(Boolean)) if (/^ {2}[Q→] {2}/.test(row)) parts.push([row.replace(/^ {2}Q {2}/, "").replace(/^ {2}→ {2}/, "→ ")]); else parts.at(-1)?.push(row.trim());
    return { asked: { ...SENDS, about: parts.map((part) => joined(part, width - 7)).join("\n") || null, options: options(["Submit"]), ...back }, cursor: 0, keys: ["1"], own: null, page };
  }
  const writes = /^ {2}type answer {2}↵ save/.test(hint), [, most] = /^ {2}↑↓ select {2}(?:1-)?(\d) \/ ↵/.exec(hint) ?? [];
  const head = body.findIndex((row) => /^ \? /.test(row)), first = body.findIndex((row, at) => at > head && !body[at - 1] && /^ {2}(?:[→ ] \[1\]|\[[ ✓]\]) /.test(row));
  if ((!writes && !most) || head < 0 || first < 0) return null;
  const many = /^ {2}\[/.test(body[first]!), ROW = many ? /^ {2}(\[[ ✓]\]) (.*)$/ : /^ {2}([→ ] \[\d\]) (.*)$/, found: { mark: string; label: string[]; detail: string[]; at: number }[] = [];
  for (const [index, row] of body.slice(first).entries()) {
    const [, mark, label] = ROW.exec(row) ?? [], one = found.at(-1);
    if (mark !== undefined && (many || mark.slice(3, -1) === String(found.length + 1))) found.push({ mark, label: [label!], detail: [], at: tabsAt + 1 + first + index });
    else if (!row) continue;
    // an answer goes on under its own words, which in a list with numbers is where its description stands: it does only where the next word had no room
    else if (one && !one.detail.length && (many ? /^ {6}\S/.test(row) : Bun.stringWidth(`${one.label.at(-1)} ${row.trim().split(" ")[0]}`) > width - 8)) one.label.push(row);
    else if (one && /^ {8}/.test(row)) one.detail.push(row);
    else return null;
  }
  // what is out of sight above or below may be an answer
  if (found.length < 2 || (most && Number(most) !== Math.min(found.length, 9))) return null;
  const labels = found.map(({ label }) => joined(label, width - (many ? 6 : 8))), details = found.map(({ detail }) => joined(detail, width - 8)), ticks = found.map(({ mark }) => mark === "[✓]");
  const [, name = "", typed = ""] = /^(.*?)(?:: (.*)|:)?$/.exec(labels.at(-1)!) ?? [];
  if (writes && name !== "Other") return null;
  // somebody who comes back finds the pointer at the answer, in bold; one that nobody gave yet is not
  const cursor = found.findIndex(({ mark }) => mark.startsWith("→")), chosen = !many && !writes && drawnCells[found[cursor]?.at ?? -1]?.some(({ bold }) => bold) === true;
  const had = typed && !writes ? { words: typed, taken: many ? ticks.at(-1)! : chosen && cursor === found.length - 1 } : null;
  const given = { options: many ? ticks.slice(0, -1).flatMap((tick, at) => tick ? [String(at + 1)] : []) : chosen && cursor < found.length - 1 ? [String(cursor + 1)] : [], text: had?.taken ? had.words : null };
  const text = asProse(paragraphs(body.slice(head, first).filter((row) => !writes || !row.startsWith("   Type your answer, then press Enter")).map((row) => row.slice(3))), width - 3), topic = tabs && !/^Q\d$/.test(tabs.name) ? tabs.name : "";
  return {
    asked: {
      text, about: null, ...topic && { topic }, ...tabs && placed(before + 1, tabs.all - 1), ...writes ? {} : back, many, write: true, optional: true, prose: true, ...(given.options.length > 0 || given.text !== null) && { given },
      options: options(labels.slice(0, -1), details),
    },
    cursor: Math.max(cursor, 0), keys: labels.map((_, at) => String(at + 1)), write: String(labels.length), own: writes ? typed.trim() : null, ...many && { ticks: ticks.slice(0, -1) }, had, skips: many || !chosen, page,
  };
}

/** What it asks before it begins, and before it goes on by itself: answers without numbers. */
function choice({ rows: drawn, width }: Frame): Dialog | null {
  const bare = unbarred(drawn, width), end = bare ? drawn.findLastIndex((row, at) => row !== bare[at]) + 1 : 0;
  // what scrolls may break off right over the answers
  const rows = bare ? [...bare.slice(0, end), "", ...bare.slice(end)] : drawn, hintAt = rows.findLastIndex((row) => /^ ↑↓ navigate · Enter select · Esc /.test(row)), body = rows.slice(1).filter((_, at) => at + 1 !== hintAt);
  const pointer = body.findIndex((row) => /^ {2}❯ \S/.test(row)), parts = paragraphs(body), at = parts.findIndex((part) => part.includes(body[pointer]!));
  if (hintAt < 0 || pointer < 0 || body.some((row) => /^ {2}❯ /.test(row) && row !== body[pointer])) return null;
  const isAnswer = (row: string): boolean => /^ {2}[❯ ] \S/.test(row), word = (row: string): string => whole(row, width).slice(4);
  // in a full screen they stand under each other, and what the one at the pointer means in the end; else each has its own words under it
  const spread = parts[at + 1] !== undefined && parts[at]!.length > 1 && hintAt === 1, from = parts.findIndex((part) => part.every(isAnswer));
  if (from < 0 || !parts[at]!.every(isAnswer)) return null;
  const answers = spread ? parts.slice(from).map(([label, ...detail]) => ({ label: word(label!), detail: joined(detail, width - 4) })) : parts[at]!.map((row) => ({ label: word(row), detail: "" }));
  const about = parts.slice(0, spread ? from : at), isFolder = rows[0]!.startsWith(" Trust"), cut = bare !== null || about.flat().some((row) => isShort(row, width) || /^ ◂? ?page /.test(row));
  return {
    asked: { text: rows[0]!.trim(), about: about.map((part) => isFolder ? dedented(part) : joined(part, width - 1)).join("\n\n") || null, ...cut ? { cut } : {}, many: false, write: false, options: options(answers.map(({ label }) => label), answers.map(({ detail }) => detail)) },
    cursor: spread ? at - from : parts[at]!.indexOf(body[pointer]!), own: null, page: "",
  };
}

const read = (screen: Screen): Dialog | null => { const on = dialogOn(screen); return on && "asked" in on ? on : null; };
export const question = (screen: Screen): Asked | null => { const on = dialogOn(screen); return on && "asked" in on ? on.asked : on; };

/** Its line for own words has one row, and shows the end of what has no more room there. */
const shows = (own: string, text: string): boolean => showsText([own], text) || (own.length >= 8 && text.replace(/\s+/g, " ").trim().endsWith(own));

export function press(screen: Screen, { options: ids, text, over: was }: Choice): Press | null {
  const dialog = read(screen);
  if (!dialog) return null;
  const { asked, cursor, keys, write, own, ticks, had, skips, page } = dialog, at = JSON.stringify([page, cursor, own, ticks, had]), chosen = ids.map((id) => asked.options.findIndex((option) => option.id === id)), over = was?.text;
  if (chosen.includes(-1) || (text && !write) || (chosen.length === 0 && !text ? !asked.optional || !skips : !asked.many && chosen.length !== (text ? 0 : 1))) return null;
  if (own !== null) {
    if (text && shows(own, text)) return { at, key: "enter", ...ticks ? {} : { last: true } };
    if (own) return over && (beginsText([own], over) || shows(own, over)) ? { at, key: "ctrl+u" } : null;
    return text ? { at, text: text.replace(/\s*\n\s*/g, " ") } : { at, key: "up" };
  }
  if (!keys) { const to = chosen[0]!; return to === cursor ? { at, key: "enter", last: true } : { at, key: to > cursor ? "down" : "up" }; }
  if (!ticks) return text ? { at, key: write! } : chosen.length === 0 ? { at, key: "tab", last: true } : { at, key: keys[chosen[0]!]!, last: true };
  const other = ticks.findIndex((tick, row) => tick !== chosen.includes(row));
  if (other >= 0) return { at, key: keys[other]! };
  const isDone = text ? had?.taken === true && showsText([had.words], text) : had?.taken !== true;
  // those that somebody else left there stay
  return isDone ? { at, key: "tab", last: true } : had?.taken && had.words !== over ? null : { at, key: write! };
}

interface Composer { rows: Cell[][]; top: number; sign: string; /** What stands under it. */ under: string[]; /** It is the line of a talk beside the conversation. */ beside: boolean; /** Of a long text some rows are out of sight, which its edge says. */ cut: boolean }
/** The box to write in, over its status; the names that go on what is typed stand between them. */
function composerOn(screen: Screen): Composer | null {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => /^ ?╰─.*─╯$/.test(line)), top = lines.findLastIndex((line, at) => at < end && /^ ?[╭├].*─[╮┤]$/.test(line)), edge = lines[end]?.search(/╰/) ?? 0;
  const inner = lines.slice(top + 1, end), under = lines.slice(end + 1).filter(Boolean), list = under.filter((line) => /^ ?│.*│$/.test(line));
  const [, sign] = /^ ?│ ([>!])(?: |$)/.exec(inner[0]?.replace(/│$/, "") ?? "") ?? [];
  if (top < 0 || !sign || !inner.every((line) => /^ ?│.*│$/.test(line)) || under.length - list.length > 2) return null;
  return { top, sign, under, beside: lines[top]!.trim().startsWith("├"), cut: [top, end].some((edge) => /[↑↓] \d+ more/.test(lines[edge]!)), rows: screen.split(/\r?\n/).slice(top + 1, end).map((line) => cells(line).slice(edge + 4, -2)) };
}

/** What somebody typed has no colour, or is a command, in bold. What Kimi proposes to go on with is grey. */
function typedIn({ rows }: Composer): string {
  return rows.map((row) => row.filter(({ char, color, bold }) => char === " " || color === "" || bold).map(({ char }) => char).join("").trimEnd()).join("\n").trimEnd();
}
/** Behind `!` a message is a command for the shell, and in a talk beside the conversation it is none for that. */
export function input(screen: Screen): "empty" | "draft" | null {
  const line = composerOn(screen);
  return !line || line.sign === "!" || line.beside ? null : typedIn(line).trim() ? "draft" : "empty";
}
export const typed = (screen: Screen): string | null => { const line = composerOn(screen); return line && !line.beside ? `${line.sign === "!" ? "!" : ""}${typedIn(line)}`.trim() : null; };
export const written = (screen: Screen): string | null => composerOn(screen)?.cut ? null : typed(screen);

/** Whether a talk beside the conversation stands over its line, or a list of names under it: those take the key that stops it. */
const covers = (screen: Screen): boolean => { const line = composerOn(screen); return !line || line.beside || line.under.length > 2; };

/** "⠸ Working for 1m 5s" stands over its line, and behind that a tip that changes; while a tool runs only a moon. */
const WORKS = /^ {2}[\u2800-\u28ff] Working for (?:(\d+)m )?(\d+)s\b.*$/, MOON = /^ {2}[\u{1f311}-\u{1f318}](?: ·.*)?$/u;
export function turn(screen: Screen): { seconds: number | null; stops: number; open?: boolean } {
  const lines = linesOf(screen), [, minutes = 0, seconds] = WORKS.exec(lines.findLast((line) => WORKS.test(line)) ?? "") ?? [];
  return { seconds: seconds === undefined ? null : Number(minutes) * 60 + Number(seconds), stops: lines.filter((line) => /^ {2,3}Interrupted by user$/.test(line)).length, open: covers(screen) };
}
export const steady = (screen: Screen): Screen => linesOf(screen).filter((line) => !WORKS.test(line) && !MOON.test(line)).join("\n");

/** What waits stands over its line, under a rule, a row each. A low pane has room for none of them, and says so only by the keys for it. */
export function queued(screen: Screen): number {
  const line = composerOn(screen), over = line ? linesOf(screen).slice(0, line.top) : [], hint = over.at(-1) ?? "";
  if (!/^ {2,3}(?:\d+ queued · )?↑ to edit · /.test(hint)) return 0;
  const rows = over.slice(over.findLastIndex((row) => RULE.test(row)) + 1, -1).filter((row) => /^ {2,3}❯ /.test(row)).length;
  return Number(/(\d+) queued/.exec(hint)?.[1] ?? Math.max(rows, 1));
}

/** "[1 task running]", "[2 agents running]" in the line under its box. */
export const background = {
  shown(screen: Screen): boolean | null {
    const under = composerOn(screen)?.under;
    // a narrow pane has no room for all of it
    return under?.some((row) => /\[[1-9]\d* (?:task|agent)s? running\]/.test(row)) ? true : !under || under.at(-2)?.endsWith("…") ? null : false;
  },
};

/** What it shows since it began, where nobody has said anything there. */
export function unsaid(terminal: string): string | null {
  const lines = linesOf(terminal), at = lines.findLastIndex((line) => /^ ?│ {2}▐█▛█▛█▌ {2}Welcome to Kimi Code!/.test(line)), since = lines.slice(at);
  return at < 0 || since.some((line) => /^ ?[❯●$] /.test(line)) ? null : since.join("\n");
}

/** The sign lies over the last rows of the conversation. */
export const isUp = (terminal: string): boolean => { const line = composerOn(terminal); return line !== null && linesOf(terminal).slice(Math.max(0, line.top - 12), line.top).some((row) => / {2}↓ Jump to bottom(?: {2}|│|$)/.test(row)); };
