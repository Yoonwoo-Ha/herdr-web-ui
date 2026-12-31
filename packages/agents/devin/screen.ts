import type { Runs } from "../../wire/v1.ts";
import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { cells, dedented, joined, linesOf, placed, says, showsText, UNREADABLE, unsaidUnder } from "../screen.ts";

/** The rule over its line, which has the conversation's name in it, or that it is in bash or handoff mode, and the one under it. */
const OVER = /^─.*─$/, UNDER = /^─{8,}$/;
/** `!` where it runs in the shell what is written there, and `&` where it hands that over to Devin's cloud. */
const LINE = /^[❭!&](?: |$)/;

/** The beginning of a command's name, without the rest that it proposes: nothing that somebody typed has a colour. */
function begunIn(line: string): string {
  const row = cells(line), rest = row.findIndex(({ color }, at) => at > 2 && color !== "");
  return row.slice(0, rest < 0 ? undefined : rest).map(({ char }) => char).join("").trimEnd();
}

/** Its line: the rows of it, the one its rule stands on, and what stands under it, its status or a list of commands. */
interface Box { top: number; rows: { text: string; own: boolean }[]; under: string[] }
function boxOn(screen: Screen): Box | null {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => UNDER.test(line)), top = lines.findLastIndex((line, at) => at < end && OVER.test(line));
  // what else it puts there, a list or a talk beside the conversation, has no such sign right under the rule
  if (top < 0 || !LINE.test(lines[top + 1] ?? "")) return null;
  const raw = screen.split(/\r?\n/).slice(top + 1, end);
  return { top, rows: raw.map((line, at) => ({ text: at === 0 && /^. \/\S*$/.test(lines[top + 1]!) ? begunIn(line) : lines[top + 1 + at]!, own: cells(line).slice(2).every(({ char, color }) => char === " " || color !== "") })), under: lines.slice(end + 1).filter(Boolean) };
}

/** What it says itself on an empty line, for a terminal that tells no colours: there it is grey. */
const HINTS = ["Ask Devin to build features, fix bugs, or work on your code", "Guide Devin while it works", "Press Enter to send queued messages now", "Run a shell command", "Describe the task to hand off"];

/** All that somebody typed into its line, with the sign of its mode; null where that is not on the screen. */
export function written(screen: Screen): string | null {
  const box = boxOn(screen);
  if (!box) return null;
  const { rows } = box, words = rows.map(({ text }) => text.slice(2)).join("\n").trim();
  const isOwn = screen.includes("\x1b[") ? rows.every(({ own }) => own) : HINTS.some((hint) => showsText([words], hint));
  return rows[0]!.text[0]!.replace("❭", "") + (isOwn ? "" : words);
}
/** In another mode it would run a message, or give it away. */
export function input(screen: Screen): "empty" | "draft" | null {
  const typed = written(screen);
  return typed === null ? null : typed === "" ? "empty" : "draft";
}

/** What stands right over its line while it works: what it does, and under that the messages it keeps for after the turn. */
function aboveOn(screen: Screen): string[] {
  const box = boxOn(screen), lines = linesOf(screen).slice(0, box?.top ?? 0);
  return lines.slice(lines.findLastIndex((line) => !line) + 1);
}
/** Esc twice, the second one soon after the first. Its status names the key; the pane may be too narrow for all of that. */
export function stop(screen: Screen): string | null {
  const [, times] = /^[\u2800-\u28ff]+ .*?\(esc (twice|again)\b/.exec(joined(aboveOn(screen))) ?? [];
  return times ? times === "again" ? "esc" : "esc esc" : null;
}
const QUEUE = /^── (\d+) queued ─/;
export const queued = (screen: Screen): number => Number(aboveOn(screen).map((line) => QUEUE.exec(line)?.[1]).find(Boolean) ?? 0);
/** Of each its first line, as far as that has room. */
export const waiting = (screen: Screen): string[] => {
  const above = aboveOn(screen), at = above.findIndex((line) => QUEUE.test(line));
  return at < 0 ? [] : above.slice(at + 1).flatMap((line) => /^○ (.+)$/.exec(line)?.[1] ?? []);
};

export const compacts = says(/^[\u2800-\u28ff]+ Compacting…$/);
/** Its name stands beside its sign, wherever a conversation begins. A person's words have a bar before them. */
export const unsaid = (terminal: string): string | null => unsaidUnder(terminal, /^[\u2800-\u28ff]+ {2}Devin CLI$/, /^[❭┃](?: |$)/);
/** The commands it left running stand in its status: `SWE-2 Flash Medium · 1 shell ↓`. */
export const leaves = (terminal: string): boolean => boxOn(terminal)?.under.some((line) => / · \d+ shells? ↓/.test(line)) ?? false;

/** `Plan · SWE-2 Flash Medium · 1 shell ↓`: the mode, unless that is about what it asks first, which stands behind. The model has its effort in its name. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const { under: [status = "", ...more] } = boxOn(screen) ?? { under: [] }, [mode = "", ...rest] = status.split(/ {2,}/)[0]!.split(" · "), isMode = /^(?:Plan|Ask)$/.test(mode), name = isMode ? rest[0] : mode;
  // a word on a key stands there for a moment, and what has no room ends in dots
  if (!name || more.length > 0 || /^Press |…$/.test(name)) return recorded ?? {};
  return { ...recorded, model: recorded?.model?.name === name ? recorded.model : { id: name, name }, plans: mode === "Plan" };
}

/** A row that can be chosen, what stands under it, and the number that chooses it at once. */
interface Row { label: string; more: string[]; number: string | null; tick: boolean | null }
interface Dialog {
  asked: Asked;
  /** The key that gives each answer at once; null where only the pointer gets there. */
  keys: (string | null)[];
  ticks: boolean[];
  /** Where the pointer is, among the answers and then the row for own words. */
  cursor: number;
  /** What stands in that row; null without one. */
  own: string | null;
  at: string;
}

/** What its keys do stands last, on one row or two. A row that has no room for all of them loses the first ones. */
const KEYS = /↵ confirm\b.*esc (?:cancel|clear)/;
/** Rows as far as their first, with a bar before the one at the pointer. */
const isRow = (line: string): boolean => /^ ?[┃❭] /.test(line) || /^ {2,}\S/.test(line);

function dialogOn(screen: Screen): Dialog | null {
  const lines = linesOf(screen), raw = screen.split(/\r?\n/), last = lines.findLastIndex(Boolean), first = lines.slice(0, last).findLastIndex((line) => !line) + 1, keys = joined(lines.slice(first, last + 1));
  if (last - first > 2 || !KEYS.test(keys) || /\b(?:type search|alt\+)/.test(keys)) return null;
  const end = first - 1, from = lines.slice(0, end).findLastIndex((line) => !line) + 1, block = lines.slice(from, end);
  if (from < 2 || block.length < 2 || !block.every(isRow) || !block.some((line) => /^ ?[┃❭] /.test(line))) return null;
  // the row at the pointer has its colour as far as the pane goes; another one may hold what was not wiped off
  const head = lines.slice(0, from - 1), about = head.slice(head.findLastIndex((line) => !line) + 1), bar = Bun.stripANSI(raw.slice(from, end).find((_, at) => /^ ?[┃❭] /.test(block[at]!))!), columns = bar.endsWith(" ") ? Bun.stringWidth(bar) : Math.max(...lines.map((line) => Bun.stringWidth(line)));
  // that is done in a browser beside the terminal
  if (about[0] === " How would you like to log in?") return { asked: UNREADABLE, keys: [], ticks: [], cursor: 0, own: null, at: "" };
  if (/^ {2}\S.* › /.test(about[0] ?? "")) return asks(raw.slice(from, end), about, raw[from - 1 - about.length]!, columns);
  return about.some((line) => /^ [│└] /.test(line)) || /^ ● /.test(about.at(-1) ?? "") ? allows(block, head, columns - 3) : trusts(block, head, columns);
}

/** Rows with a number before each, as `1 Yes, trust` or `┃ 2 No`. */
function numberedIn(block: readonly string[]): { rows: Row[]; cursor: number } | null {
  const rows: Row[] = [];
  let cursor = -1;
  for (const line of block) {
    const [, bar, number, label] = /^ ?([┃❭ ]) (\d) (\S.*)$/.exec(line) ?? [];
    if (label !== undefined && Number(number) === rows.length + 1) { if (bar !== " ") cursor = rows.length; rows.push({ label, more: [], number: number!, tick: null }); }
    else if (rows.length > 0) rows.at(-1)!.more.push(line.replace(/^ ?[┃❭]/, " ").trim());
    else return null;
  }
  return cursor < 0 ? null : { rows, cursor };
}
const optionsOf = (rows: readonly Pick<Row, "label" | "more">[]): Asked["options"] => rows.map(({ label, more }, at) => ({ id: String(at + 1), label, detail: joined(more) || null }));

/** Whether it may work in a folder that is new to it. */
function trusts(block: readonly string[], head: readonly string[], columns: number): Dialog | null {
  const asked = head.findLastIndex((line) => /^ ✱ Do you trust\b/.test(line)), found = numberedIn(block);
  if (asked < 0 || !found) return null;
  const parts = head.slice(asked), gap = parts.indexOf(""), folder = parts.slice(gap + 1), said = parts.slice(0, gap).map((line) => line.replace(/^ ✱/, "  "));
  if (gap < 0 || folder.length === 0 || folder.includes("")) return null;
  return {
    // nothing marks where a long path goes on
    asked: { text: joined(said, columns - 3), about: folder.map((line) => line.trim()).join("\n"), many: false, write: false, options: optionsOf(found.rows) },
    keys: found.rows.map(({ number }) => number), ticks: [], cursor: found.cursor, own: null, at: "",
  };
}

/** For how long it allows: four squares, of which so many are lit, and the word for it. A number gives that answer at once. */
const SCOPES = [["Once", "Allow once"], ["Session", "Allow for this session"], ["Project", "Allow for this project"], ["Always", "Always allow"]] as const;
const MODES = ["Yes, switch to accept edits mode", "Yes, switch to bypass mode"];

/** What it does next, under a title, and whether it may: a command, a file it writes, or its plan. */
function allows(block: readonly string[], head: readonly string[], columns: number): Dialog | null {
  const title = head.findLastIndex((line) => /^ ● \S/.test(line)), body = head.slice(title + 1);
  // all of these rows belong to it
  if (title < 0 || !body.every((line) => /^ [│└](?: |$)/.test(line) || CUT.test(line))) return null;
  const told = body.filter((line) => !CUT.test(line)).map((line) => line.slice(3)), cut = told.length < body.length;
  const text = head[title]!.slice(3), on = { ticks: [], own: null, at: "" }, plan = numberedIn(block);
  if (plan) {
    const file = told.findIndex((line) => line.startsWith("Plan file:")), words = joined(file < 0 ? told : told.slice(0, file), columns);
    const rows = plan.rows.map(({ label }) => { const [name, note] = apart(label); return { label: name.endsWith("…") ? MODES.find((mode) => mode.startsWith(name.slice(0, -1)) && (mode === MODES[0]) === /accept|edits/i.test(note ?? "")) ?? name : name, more: note ? [note.replace(/^\((.*)\)$/, "$1")] : [] }; });
    return { ...on, asked: { text, about: words || null, ...file >= 0 && { plan: true as const }, ...cut && { cut }, many: false, write: false, options: optionsOf(rows) }, keys: plan.rows.map(({ number }) => number), cursor: plan.cursor };
  }
  const cursor = block.findIndex((line) => line.startsWith("┃")), rows = block.map((line) => line.slice(2)), scope = /^Allow +(?:← )?(◼+)(?: →)? +(\w+)(?: +(\S.*))?$/.exec(rows[0]!);
  const isScoped = scope?.[1] === "◼◼◼◼" && SCOPES.some(([name]) => name === scope[2]), others = rows.slice(1).map((row) => { const [label, note] = apart(row); return { label, more: note ? [note] : [] }; });
  // one that is not known may be what had no room in the row before
  if (!/^Allow\b/.test(rows[0]!) || !others.every(({ label }) => /^(?:Accept edits mode|Bypass mode|Deny)$/.test(label))) return null;
  const [label, note] = scope ? [`Allow: ${scope[2]}`, scope[3]] : apart(rows[0]!), first = isScoped ? SCOPES.map(([, label], at) => ({ label, more: at > 0 && scope[3] ? [scope[3]] : [] })) : [{ label, more: note ? [note] : [] }];
  return {
    ...on, asked: { text, ...isScoped && { ours: SCOPES.map(([, label]) => label) }, about: commandIn(told, columns) ?? (dedented(told.filter((line) => line.trim()).length > 0 ? told : [""]).trimEnd() || null), ...cut && { cut }, many: false, write: false, options: optionsOf([...first, ...others]) },
    // the rows under the first are reached by the pointer alone
    keys: [...first.map((_, at) => isScoped ? String(at + 1) : null), ...others.map(() => null)], cursor: isScoped && cursor > 0 ? cursor + SCOPES.length - 1 : cursor,
  };
}
const CUT = /^\[\.\.\. \d+ lines? truncated\b/;
/** What stands behind a row in another colour, two spaces from it. */
const apart = (row: string): [string, string?] => { const [label = "", ...note] = row.split(/ {2,}/); return note.length > 0 ? [label, note.join(" ")] : [label]; };

/** The rows of a command as it was, `$` before the first and two spaces before each other: one goes on where the next one's first word had no room. */
function commandIn(rows: readonly string[], columns: number): string | null {
  if (!rows[0]?.startsWith("$ ")) return null;
  const lines: string[] = [];
  let last = "";
  for (const row of rows.map((row) => row.slice(2))) {
    const word = row.split(" ")[0]!, goesOn = lines.length > 0 && word !== "" && Bun.stringWidth(last) + 1 + Bun.stringWidth(word) > columns - 2;
    if (goesOn) lines.push(joined([lines.pop()!, row], columns - 2)); else lines.push(row);
    last = row;
  }
  return lines.join("\n").trimEnd();
}

/**
 * Its questions, one at a time under the names of all: `Color ✓ · Size › Which size?`, the one that is shown in a colour of its
 * own. The last row is for own words; at the pointer it takes them, and all numbers are gone.
 */
function asks(block: readonly string[], about: readonly string[], names: string, columns: number): Dialog | null {
  const head = joined(about, columns), cut = head.indexOf(" › "), tabs = head.slice(0, cut).split(" · "), grey = cells(names).find(({ char }) => char === "›")?.color || undefined;
  const isShown = (at: number): boolean => { const before = 2 + tabs.slice(0, at).join(" · ").length + (at > 0 ? 3 : 0), cell = cells(names)[before]; return cell !== undefined && cell.char === tabs[at]![0] && cell.color !== grey; };
  const shown = tabs.length === 1 ? 0 : grey ? tabs.findIndex((_, at) => isShown(at)) : -1;
  const rows: Row[] = [];
  let cursor = -1, own: string[] | null = null;
  for (const line of block) {
    const all = cells(line), text = all.map(({ char }) => char).join("").trimEnd(), [, bar, tick, mark, label] = /^([┃ ]) (?:([□■]) )?(?:(\d|·| ) )(\S.*)$/.exec(text) ?? [], indent = tick ? 6 : 4;
    const isGrey = grey !== undefined && all.slice(indent).find(({ char }) => char.trim())?.color === grey, isOther = label === "Other" && !own;
    // Devin gives the row for own words no number where one answer is all
    if (label !== undefined && (mark !== " " || tick || isOther) && !isGrey) {
      if (own) return null;
      if (bar === "┃") cursor = rows.length;
      rows.push({ label, more: [], number: /\d/.test(mark!) ? mark! : null, tick: tick ? tick === "■" : null });
      if (isOther) own = [];
    } else if (rows.length === 0) return null;
    else {
      const row = rows.at(-1)!, words = text.replace(/^┃/, " ").trim();
      // what explains an answer is grey, and what is not goes on with it
      if (own || isGrey || grey === undefined || row.more.length > 0) (own ?? row.more).push(words); else row.label = joined([row.label, words], columns - indent);
    }
  }
  const answers = rows.slice(0, -1), many = rows.some(({ tick }) => tick !== null), typed = own && (own[0]?.startsWith("└") ? joined([own[0].slice(1), ...own.slice(1)], columns - 6) : "");
  if (typed === null || cursor < 0 || answers.length === 0 || (many && rows.some(({ tick }) => tick === null))) return null;
  const text = head.slice(cut + 3).trim(), topic = tabs[shown]?.replace(/ (?:✓|\d+)$/, "");
  return {
    asked: { text: many ? text.replace(/\s*\(multi-select\)$/, "") : text, about: null, ...topic && { topic }, ...placed(shown + 1, tabs.length), many, write: true, prose: true, options: optionsOf(answers) },
    keys: answers.map((_, at) => at < 9 ? String(at + 1) : null), ticks: many ? rows.map(({ tick }) => tick === true) : [], cursor, own: typed, at: tabs.map((name, at) => at === shown ? `›${name}` : name).join("·"),
  };
}

export const question = (screen: Screen): Asked | null => dialogOn(screen)?.asked ?? null;

export function press(screen: Screen, { options, text }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked, keys, ticks, cursor, own } = dialog, chosen = options.map((id) => asked.options.findIndex((option) => option.id === id)), write = asked.options.length, at = JSON.stringify([dialog.at, cursor, ticks, own]);
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;
  // its line holds one line, and what somebody typed there in the terminal stays
  const words = text?.replace(/\s*\n\s*/g, " ").trim(), isWriting = own !== null && cursor === write;
  if (own && (!words || !showsText([own], words))) return null;
  if (asked.many) {
    const other = ticks.slice(0, write).findIndex((tick, row) => tick !== chosen.includes(row));
    // a number would be one more of the own words
    if (other >= 0) return isWriting ? { at, key: "up" } : { at, key: keys[other] ?? "down" };
    if (!words) return isWriting ? { at, key: "up" } : { at, key: "enter", last: true };
    if (own) return isWriting ? { at, key: "up" } : { at, key: "enter", last: true };
    return isWriting ? { at, text: words } : { at, key: "down" };
  }
  if (words) return !isWriting ? { at, key: "down" } : own ? { at, key: "enter", last: true } : { at, text: words };
  if (isWriting) return { at, key: "up" };
  const [row = 0] = chosen, key = keys[row];
  if (key) return { at, key, last: true };
  return row === cursor ? { at, key: "enter", last: true } : { at, key: row > cursor ? "down" : "up" };
}
