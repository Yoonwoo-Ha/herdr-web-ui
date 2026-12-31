import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { answersOf, asProse, beginsText, type Cell, cells, joined, linesOf, MORE, numbered, paragraphs, parted, placed, SENDS, showsText, tabsIn, unwrapped } from "../screen.ts";

/** A question, and how it stands. `null` in the place of a key: this answer cannot be given with keys. `had`: own words that it was answered with before, and whether they still count. */
interface Dialog { asked: Asked; ticks: boolean[]; own: string[] | null; had?: { words: string; taken: boolean } | null; /** The words there have several lines, of which no key takes out more than one. */ lines?: boolean; page: string; keys: (string | null)[]; /** The answer whose key only has it say what that means. */ shows?: number }

const options = (labels: readonly string[], details: readonly (string | null)[] = []): Asked["options"] =>
  labels.map((label, at) => ({ id: String(at + 1), label, detail: details[at] ?? null }));
const words = (row: readonly Cell[]): string => row.map(({ char }) => char).join("").trimEnd();
const OWN = "Type your own answer";

/** What OpenCode asks stands at the bottom, behind a line at its left, in place of the line to write on. */
function boxOn(screen: Screen): Cell[][] {
  const rows = screen.split(/\r?\n/).map(cells);
  while (rows.length > 0 && !words(rows.at(-1)!)) rows.pop();
  const at = rows.findLastIndex((row) => !/^ *┃/.test(words(row)));
  // where it reaches the top of the pane, some of it may be out of sight
  if (at < 0) return [];
  return rows.slice(at + 1).map((row) => {
    const line = row.findIndex(({ char }) => char === "┃"), outside = row[line - 1]?.back, inside = row.slice(line + 1);
    // beside a wide conversation stands another column
    const end = outside ? inside.findIndex(({ back }) => back === outside) : -1;
    return inside.slice(0, end < 0 ? inside.length : end);
  });
}

function dialogOn(screen: Screen): Dialog | null {
  const box = boxOn(screen), rows = box.map((row) => words(row).replace(/^ {1,2}/, "")), parts = paragraphs(rows);
  if (ASKS.test(parts[0]?.[0] ?? "")) return permission(box, rows);
  if (parts[0]?.[0] === "△ Reject permission") return reason(parts);
  return form(box, parts);
}

/** Behind it stands which other conversation asks, `· from Fix the login`. Where that has no room its two ends are left. */
const ASKS = /^△ Permission required( \S.*)?$/;
const SHOWS = "Shows first what that allows";
/** Whether a tool may run. Which of its buttons the keys are on, only the colours tell. */
function permission(box: readonly Cell[][], rows: readonly string[]): Dialog | null {
  // a line of the command may read like that of the buttons, which stands under all of it
  const at = box.findLastIndex((row) => /^ +Allow once +(?:Always allow +)?Reject(?: |$)/.test(words(row))), line = box[at];
  if (!line) return null;
  const labels = words(line).match(/Allow once|Always allow|Reject/g)!, text = words(line);
  const under = labels.map((label) => line[text.indexOf(label)]!.back), on = under.findIndex((back) => under.indexOf(back) === under.lastIndexOf(back) && back !== line[0]!.back);
  // in a low pane they may be out of sight, and what reads like them is a line of the command
  if (on < 0 && line.some(({ back }) => back)) return null;
  // its rows stay as they are: a path is broken too where a row is full, and nothing tells that from a new line, or from a blank there
  const head = rows.findIndex(Boolean), [, from = ""] = ASKS.exec(rows[head]!)!, end = rows.indexOf("", head), title = rows.slice(head + 1, end).map((row) => row.trim()).join("\n"), body = rows.slice(end, at).join("\n").replace(/^\n+|\n+$/g, "");
  // It goes no higher than this, and says nothing of what is left out: an empty row there may be one of the command's own. Whether it has room to grow is seen where its keys and all of
  // its foot are in sight, which are below the end of a low pane, and where nobody has it fill the screen: its key says `minimize` then
  const foot = box.slice(at), cut = box.length >= 15 || foot.length < (/ enter /.test(text) ? 2 : 4) || !foot.some((row) => /\bfullscreen\b/.test(words(row)));
  // of a patch it shows the first file alone (`permissionPresentation`)
  const file = /^→ Edit ([^]+)$/.exec(title)?.[1]?.replaceAll("\n", "");
  // what an answer for from now on allows stands in place of the call, and only while the pointer is on it. Of a tool that is not its own it tells the name alone
  const always = labels.indexOf("Always allow"), isCovered = on < 0 ? body.startsWith("This will always allow ") : on === always, tool = /^⚙Calltool(\S+)$/.exec(title.replace(/\s/g, ""))?.[1], isUntold = isCovered || tool !== undefined;
  // That list is cut in the same way. More rows left empty under it than stand between two of its lines, as where the box fills the screen, say that it is whole, unless a text in it may have such
  // rows itself: a word of a command has line breaks only with one of these signs, and the name of a folder has them as they are
  const isAll = !cut || (!title.startsWith("←") && box.slice(0, at).findLastIndex((row) => words(row).trim()) < at - 4 && !/["'`({\\]/.test(body));
  // the one thing that some tools are given stands there by its name, as `URL: https://…`, which the call has in other letters
  const label = /^(?:→ (?:Read|List) |[✱◈] |% WebFetch )/.test(title) ? /^(?:URL|Path|Pattern|Query): / : /^\$(?: |\n+)/;
  return {
    asked: {
      text: (tool ? `Call tool ${tool}` : title.replace(/^\S+ /, "") || "Permission required") + from, about: isUntold ? null : body.replace(label, "") || null, ...cut || isUntold ? { cut: true } : {}, ...isUntold ? { called: { ...tool && { tool }, part: "" } } : {},
      ...file ? { alone: file } : {}, ...from ? { elsewhere: true } : {}, many: false, write: false, options: options(labels, file ? [`${file}, …`] : []),
      ...always < 0 ? {} : { under: { [always + 1]: !isCovered ? SHOWS : body.replace(/\n+/g, "\n") + (isAll ? "" : `\n…${MORE}`) }, ...isCovered && isAll ? {} : { ours: [isCovered ? MORE : SHOWS] } },
    },
    ticks: [], own: null, page: String(on), ...isCovered ? {} : { shows: always },
    keys: labels.map((label, to) => to === on ? isCovered && !isAll ? null : "enter" : on < 0 ? label === "Reject" && /fullscreen/.test(words(box.at(-2) ?? []) + text) ? "escape" : null : (to - on + labels.length) % labels.length === 1 ? "right" : "left"),
  };
}

/** Why a subagent may not: words for it, or none. In a wide terminal they stand on the row of the keys too. */
function reason([, [text = ""] = [], ...parts]: string[][]): Dialog | null {
  const keys = /(?:^| )enter confirm +esc cancel *$/, rows = parts.flat(), own = rows.map((row) => row.replace(keys, "").trim()).filter(Boolean);
  if (!rows.some((row) => keys.test(row))) return null;
  return { asked: { text, about: null, many: false, write: true, options: options(["Reject"]) }, ticks: [], own, page: "why", keys: [own.length > 0 ? null : "enter"] };
}
/** It asks that after its Reject, and does nothing before somebody has said why, or that they do not. */
export const asksMore = (screen: Screen, label: string): string | null | undefined => { const dialog = label === "Reject" ? dialogOn(screen) : null; return dialog?.page === "why" ? dialog.keys[0] : undefined; };

/** The questions of its question tool. A number takes an answer, but where the pointer is on the line for own words: there it is one of them. */
function form(box: readonly Cell[][], parts: string[][]): Dialog | null {
  const columns = Math.max(0, ...box.map((row) => row.length));
  // in a narrow terminal the words stand under their keys
  const keys = parts.pop()?.join(" ").replace(/\s+/g, " ").trim() ?? "";
  const does = /^(?:⇆ tab )?(?:↑↓ select )?enter (submit|confirm|toggle|edit|done) esc (?:dismiss|close)$/.exec(keys)?.[1]
    ?? /^(?:⇆ )?(?:↑↓ )?enter esc (?:tab )?(?:select )?(submit|confirm|toggle|edit|done) (?:dismiss|close)$/.exec(keys)?.[1];
  if (!does || parts.length === 0) return null;
  const several = keys.includes("⇆"), writing = keys.endsWith("close");
  const [title] = parts[0]!, isTool = parts.length > 2 && title === "Questions", head = isTool ? parts.slice(1) : parts, pages = several ? head.shift()! : [];
  // one tab for each question and one to hand them in, or how far one is where those have no room
  const [, at, all] = /^(?:Field (\d+) of \d+|Review) +· \d+\/(\d+) completed$/.exec(pages.join(" ").trim()) ?? [];
  const tabs = all ? { before: Number(at ?? Number(all) + 1) - 1, all: Number(all) + 1 } : tabsIn(box.filter((row) => pages.includes(words(row).replace(/^ {1,2}/, ""))).flat()), place = tabs ? placed(tabs.before + 1, tabs.all - 1) : {};
  // at the first one the key leads to the last
  const back = !writing && tabs?.before ? { back: "left" } : {};
  if (several && does === "submit" && !writing) {
    return { asked: { ...SENDS, about: head.flat().map((line) => line.trim()).join("\n") || null, options: options(["Submit"]), ...back }, ticks: [], own: null, page: "submit", keys: ["enter"] };
  }
  // own words may have an empty line
  const first = head.findLastIndex(([line]) => /^1\. /.test(line!)), answers = first < 0 ? null : numbered(head.splice(first).flatMap((part) => ["", ...part]).slice(1));
  if (!answers || head.length === 0) return null;
  const many = /^\[[ ✓]\] /.test(answers[0]!.label), rows = answers.map(({ label, more }) => [many ? label.slice(4) : label, ...more]);
  const texts = rows.map((lines) => unwrapped(lines, columns - (many ? 13 : 9)));
  // what it was answered with has a sign: before it where there may be several, else at the end of its first line. Words that are being written may end so too
  const taken = answers.map(({ label }, at) => many ? label.startsWith("[✓]") : several && label.endsWith("✓") && !(writing && at === answers.length - 1));
  const bare = (text: string, at: number): string => !many && taken[at] ? text.replace(/ *✓(?= |$)/, "") : text;
  const labels = texts.map(([label], at) => bare(label!, at)), details = texts.map(([, ...detail]) => joined(detail) || null);
  // the last line is for own words. Those of before are told from an answer by what stands under that, in a colour of its own
  const starts = box.flatMap((row, at) => /^ {0,2}\d+\. /.test(words(row)) ? [at] : []).slice(-rows.length), last = starts.at(-1)!, ink = (row: readonly Cell[]): string | undefined => row.find(({ char }) => char !== " ")?.color;
  if (starts.length < rows.length) return null;
  const others = details.slice(0, -1), told = others.length > 0 && !others.includes(null) && ink(box[starts[1]! - 1]!), plain = box.slice(last + 1, last + rows.at(-1)!.length).every((row) => ink(row) !== told);
  const empty = rows.at(-1)!.join() === OWN, kept = several && !empty && !writing, before = kept && plain;
  // without that they may be one more answer, and a number one more letter of them
  if (kept && !told) return null;
  const write = empty || writing || before, line = box[last]!.filter(({ char }) => char !== " ");
  const typed = write ? rows.pop()! : [], had = before ? { words: bare(joined(typed), rows.length), taken: taken.pop()! } : null;
  // the pointer colours the whole of its line
  const under = write && !writing && line[0]!.color !== "" && line[0]!.color === line.at(-1)!.color;
  const given = { options: rows.flatMap((_, at) => taken[at] ? String(at + 1) : []), text: had && (had.taken || !many) ? had.words : null }, text = asProse(head, columns - 6);
  return {
    // its own tool takes none of its questions for required (packages/core/src/tool/plugin/question.ts), and `tab` leads on. A form of something else only says so once it is handed in
    asked: { text, about: null, many, write, ...isTool && several && { optional: true }, prose: true, ...place, ...back, ...several && (given.options.length > 0 || given.text !== null) ? { given } : {}, options: options(labels.slice(0, rows.length), details) },
    ticks: taken.slice(0, rows.length), own: !writing ? null : empty ? [] : typed, had, lines: write && !empty && details.at(-1) !== null,
    page: [...pages, text].join("\n"), keys: rows.map((_, at) => under ? "up" : at < 9 ? String(at + 1) : null),
  };
}

export const question = (screen: Screen): Asked | null => dialogOn(screen)?.asked ?? null;

export function press(screen: Screen, { options: ids, text, over: was }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked, ticks, own, had, lines, page, keys } = dialog, at = JSON.stringify([page, ticks, own, had, keys]), over = was?.text;
  const answers = answersOf(asked), chosen = ids.map((id) => answers.findIndex((option) => option.id === id)), isEmpty = chosen.length === 0 && !text;
  if (chosen.includes(-1) || (text && !asked.write) || (isEmpty ? !asked.optional || (!asked.many && (ticks.includes(true) || had)) : !asked.many && chosen.length !== (text ? 0 : 1))) return null;
  const to = (key: string | null | undefined, last: boolean): Press | null => key ? { at, key, ...last ? { last: true } : {} } : null;
  // of several answers own words are one: the first press on them lets them go, the next one opens their line. Those that somebody else left there stay
  const lets = had && had.words !== text && (text || (asked.many && (had.taken || (had.words === over && !lines))));
  if (lets && (had.words !== over || (text && lines))) return null;
  const other = asked.many ? ticks.findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  // while words are being written, a number is one of them
  if (other >= 0) return own ? null : to(keys[other], false);
  const line = keys[0] === "up" ? "up" : asked.options.length < 9 ? String(asked.options.length + 1) : null, last = asked.many ? "tab" : "enter";
  if (own) {
    if (own.length === 0 && text) return { at, text };
    if (text ? showsText(own, text) : page === "why" && own.length === 0) return to(last, true);
    // emptied, their line is closed again
    return over && own.length === 0 ? to("enter", false) : over && !lines && beginsText(own, over) ? to("ctrl+u", false) : null;
  }
  if (lets || (text && !(asked.many && had?.taken))) return to(line, false);
  if (asked.many || isEmpty) return to("tab", true);
  const key = keys[chosen[0]!];
  return key && chosen[0] === dialog.shows ? { at, key, last: true, shows: true } : to(key, !/^(?:left|right|up)$/.test(key ?? ""));
}

/** A list that is laid over it closes with Escape, and says so in its corner. */
const isLaidOver = (lines: readonly string[]): boolean => lines.some((line) => /\S {3,}esc(?: {3}|$)/.test(line));

/** Where the box of the line to write on ends, in which row and column, and `from`, where it begins under what is listed for that: in the same box with a line at its right too, where no word of a text comes. 0 where nothing is. `top`: where that list begins. */
function edgesOf(lines: readonly string[]): { end: number; edge: number; top: number; from: number; isListed: (line: string) => boolean } {
  const end = lines.findLastIndex((line) => /^ *╹▀{8,}/.test(line)), edge = Bun.stringWidth(/^ *╹▀+/.exec(lines[end] ?? "")?.[0] ?? "") - 1;
  const isListed = (line: string): boolean => parted(line, edge)[1].startsWith("┃"), from = end < 0 ? 0 : lines.findLastIndex((line, at) => at < end && isListed(line)) + 1;
  return { end, edge, top: lines.findLastIndex((line, at) => at < from && !isListed(line)) + 1, from, isListed };
}

/** Its first version has one row for all the names of a command. */
const ROWS: ReadonlyMap<string, string> = new Map(Object.entries({ sessions: ["resume", "continue"], new: ["clear"], exit: ["quit", "q"], compact: ["summarize"], timestamps: ["toggle-timestamps"], thinking: ["toggle-thinking"], models: ["mo"], org: ["orgs", "switch-org"] }).flatMap(([row, names]) => names.map((name) => [name, row])));
/**
 * `Agent.takes`. The row that Enter takes has another ground than the line under the list; without colours it is the first, as
 * whenever the list is made anew. A name without room is cut in its midst.
 */
export function takes(screen: Screen, name: string, isWhole = false): number | null {
  const lines = linesOf(screen), { top, from } = edgesOf(lines), inside = (row = ""): Cell[] => { const all = cells(row); return all.slice(all.findIndex(({ char }) => char === "┃") + 1); };
  if (from === 0) return null;
  const all = screen.split(/\r?\n/), rows = all.slice(top, from).map(inside), ground = inside(all[from])[0]?.back;
  const others = rows.filter(([first]) => first?.back !== ground), named = (row: readonly Cell[]): string[] => (/^ *\/(\S*)/.exec(words(row).normalize("NFC").toLowerCase())?.[1] ?? "").split("…"), called = name.normalize("NFC").toLowerCase();
  const isIt = ([head = "", tail]: string[]): boolean => tail === undefined && [called, ROWS.get(called)].includes(head), chosen = named(others.length === 1 ? others[0]! : rows[0]!), [head = "", tail] = chosen;
  if (isIt(chosen)) return rows.map(named).filter(isIt).length;
  return Number(tail !== undefined ? head !== "" && called.startsWith(head) && called.endsWith(tail) : !isWhole && head.startsWith(called));
}

/** What stands in a row between the line at its left and the one in column `edge`. */
function between(row: readonly Cell[], edge: number): Cell[] {
  let width = 0;
  return row.slice(row.findIndex(({ char }) => char === "┃") + 1, row.findIndex(({ char }) => (width += Bun.stringWidth(char)) > edge));
}
/** The line to write on: a box closed by `╹▀▀▀`, its last line saying who works with which model. `list`: the rows of what may be written there, right over it. */
function lineOn(screen: Screen): { box: Cell[][]; who: Cell[]; list: Cell[][] } | null {
  const lines = linesOf(screen), { end, edge, top, from, isListed } = edgesOf(lines);
  const all = screen.split(/\r?\n/), box = end < 0 ? [] : boxOn([...from > 0 ? [""] : [], ...all.slice(from, end)].join("\n")), list = box.length === end - from ? all.slice(top, from).map((row) => between(cells(row), edge)) : [];
  // what somebody writes there may read as the corner of a list
  if (box.length < 2 || isLaidOver(lines.toSpliced(end - box.length, box.length).filter((line) => !isListed(line)))) return null;
  const who = box.pop()!;
  // behind `!` a message would be a command for the shell
  return /^ *(?:Shell)?$/.test(words(who)) ? null : { box, who, list };
}
export function input(screen: Screen): "empty" | "draft" | null {
  const line = lineOn(screen), typed = line?.box.flat().filter(({ char }) => char !== " "), dot = line?.who.find(({ char }) => char === "·");
  if (!line || !typed) return null;
  if (typed.length === 0) return "empty";
  // its own example is as grey as that dot
  if (dot?.color) return typed.every(({ color }) => color === dot.color) ? "empty" : "draft";
  return /^Ask anything…/.test(line.box.map(words).join("").trim()) ? null : "draft";
}
export const typed = (screen: Screen): string | null => lineOn(screen)?.box.map(words).join("\n") ?? null;

/**
 * Where a skill stands in the list behind an `@`, which has files, subagents and references too: what a row is of stands at its right.
 * Only the colours tell the row that a key would take. Its ground is no other one's, and its name has the colour of all else in it. A
 * name without room is cut in its midst, and where another skill reads the same nobody can tell which one is meant, also if only one is there.
 */
export function picks(screen: Screen, name: string, others: readonly string[]): Extract<Press, { key: string }> | "taken" | "open" | null {
  const { box = [], list = [] } = lineOn(screen) ?? {}, called = `@${name}`.normalize("NFC"), inks = (row: readonly Cell[]): Cell[] => row.filter(({ char }) => char !== " ");
  if (list.length === 0) {
    const typed = inks(box.flat()), last = typed.slice(typed.findLastIndex(({ char }) => char === "@"));
    // what it has taken from there is bold in every version and theme, and nothing is that somebody writes
    return words(last).normalize("NFC") === called && last.every(({ bold }) => bold) ? "taken" : null;
  }
  const rows = list.map((row) => {
    const text = words(row).trim().normalize("NFC"), kind = / {2}(skill|agent|reference)$/.exec(text)?.[1], [first = ""] = text.split(" "), [head = "", tail] = first.split("…"), drawn = inks(row);
    const isCut = (whole: string): boolean => tail !== undefined && first.length < whole.length && whole.startsWith(head) && whole.endsWith(tail);
    return { text, ground: row[0]?.back, isIt: kind === "skill" && (first === called || (isCut(called) && !others.some((other) => isCut(`@${other}`.normalize("NFC"))))), isAt: kind !== undefined && drawn[0]!.color === drawn.at(-1)!.color };
  });
  const [it, ...same] = rows.filter(({ isIt }) => isIt), rest = rows.filter((row) => row !== it);
  if (!it || same.length > 0) return "open";
  // until that key has come the same row is chosen at the same place, though more of them may come under it
  const at = it.isAt ? rows.indexOf(it) : rows.findIndex(({ ground }) => ground !== it.ground);
  if (!it.isAt) return { at: `${at} ${rows[at]?.text}`, key: "down" };
  return rest.some(({ ground, isAt }) => isAt || ground === it.ground) ? "open" : { at: `${at} ${it.text}`, key: "tab", last: true };
}

/** "2 queued · Fix the login": of several it shows the first one only. The lowest, as a message further up may say the same. */
export const queued = (screen: Screen): number => Number([...Bun.stripANSI(screen).matchAll(/^\s*┃\s+(\d+) queued · /gm)].at(-1)?.[1] ?? 0);

/** Its first page has its name in large letters, and an example in the line that no other page has. */
export const unsaid = (terminal: string): string | null => /^ *(?:▀▀▀▀ █▀▀▀ ▀▀▀▀|┃ +Ask anything…)/m.test(terminal) && !isLaidOver(linesOf(terminal)) ? terminal : null;

/** The sign stands right over the line for messages. */
export const isUp = (terminal: string): boolean => /^ +Jump to latest ↓(?: .*)?\n(?: +┃.*\n)+ +╹▀(?![\s\S]*╹▀)/m.test(terminal);
