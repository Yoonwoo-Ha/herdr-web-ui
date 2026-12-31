import type { Runs } from "../../wire/v1.ts";
import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { withFooter } from "../pi/models.ts";
import { asProse, cells, joined, linesOf, paragraphs, showsText, UNREADABLE, unwrapped } from "../screen.ts";

/** gjc draws with lines, with signs of a Nerd Font or with letters only, as somebody chose. What it draws itself begins at the left edge, and what is said a column further in. */
const RULE = /^[─-]{8,}$/, SIDE = "[│|]", POINTER = "[❯>\\uf054]", TICKED = "(?:☑|\\uf14a|\\[x\\])", FREE = "(?:☐|\\uf096|\\[ \\])";
const TOP = /^(?:╭─+╮|\+-+\+)$/, BOTTOM = /^(?:╰─+╯|\+-+\+)$/;
/** The line for messages, whose sign says where they go: to the model, or to a shell or to Python on this PC. */
const LINE = /^[│|] (?:(?:shell|python)(?: no-context)? )?> ?/, GOES_ON = /^[│|] {3}/;
/** What it says in an empty one, without its blanks. */
const HINT = /^Typeyourmessage\.\.\./;

/** While somebody asks it something beside the conversation, what stands in that line goes there. */
const BESIDE = /^ Type a follow-up · \/btw-handoff\b/;

/** The box of that line. A dialog stands in place of it, and a list for a `/` or an `@` under it. `cut`: it holds more than there is room for, and shows the end of that without its sign. */
function box(lines: readonly string[]): { top: number; end: number; cut: boolean } | null {
  const end = lines.findLastIndex((line) => BOTTOM.test(line)), top = lines.findLastIndex((line, at) => at < end && TOP.test(line)), first = lines[top + 1] ?? "", cut = GOES_ON.test(first);
  return top < 0 || !(cut || LINE.test(first)) || lines.slice(end + 1).some((line) => RULE.test(line)) || (RULE.test(lines[top - 2] ?? "") && lines.slice(Math.max(0, top - 6), top).some((line) => BESIDE.test(line))) ? null : { top, end, cut };
}

/** What stands in its line, as far as it is in sight, behind a "!" where it goes to a shell or to Python; null where that is not on the screen. A long paste stands there by its number. */
export function typed(screen: Screen): string | null {
  const lines = linesOf(screen), found = box(lines);
  if (!found) return null;
  if (input(screen) === "empty") return "";
  const text = lines.slice(found.top + 1, found.end).map((line, at) => (at === 0 && !found.cut ? line.replace(LINE, "") : line.slice(4)).replace(/ *[│|]$/, "")).join("\n").trimEnd();
  return /^[│|] [sp]/.test(lines[found.top + 1]!) && !/^[!$]/.test(text) ? `!${text}` : text;
}

/** The same, where that is all of it. */
export const written = (screen: Screen): string | null => box(linesOf(screen))?.cut ? null : typed(screen);

/** Its own words there have a colour, and those of a person have none. */
export function input(screen: Screen): "empty" | "draft" | null {
  const lines = linesOf(screen), found = box(lines);
  if (!found) return null;
  if (found.cut) return "draft";
  const typed = screen.split(/\r?\n/).slice(found.top + 1, found.end).flatMap((row, at) => {
    const all = cells(row), edge = all.findLastIndex(({ char }) => /[│|]/.test(char));
    return all.slice(at === 0 ? LINE.exec(lines[found.top + 1]!)![0].length : 1, edge).filter(({ char }) => char.trim());
  });
  if (typed.length === 0) return "empty";
  return (screen.includes("\x1b[") ? typed.every(({ color }) => color) : HINT.test(typed.map(({ char }) => char).join(""))) ? "empty" : "draft";
}

/** What an answer of a list is, as far as that is seen: null for one that is out of sight. */
interface Row { label: string | null; tick?: boolean | undefined }
interface Dialog {
  asked: Asked;
  rows: Row[];
  /** The row of `rows` the pointer is on. */
  cursor: number;
  /** The rows for own words and for being done with the ticks, where there are such. */
  other?: number | undefined; done?: number | undefined;
  /** What stands in the line for own words, while that is open. */
  own?: string[] | undefined;
  /** Its keys, where they are others than up and down. */
  keys?: { back: string; on: string; into: string };
}

const OTHER = "Other (type your own)", CLARIFIES = "Ask about these choices", RECOMMENDED = / \(Recommended\)$/;
/** The seconds that are left count down behind the words. */
const LEFT = / \((\d+)s\)$/;
const leftIn = (words: string): { left?: number } => { const left = LEFT.exec(words)?.[1]; return left ? { left: Number(left) } : {}; };
const optionsOf = (labels: readonly string[]): Asked["options"] => labels.map((label, at) => ({ id: String(at + 1), label, detail: null }));

/** What stands between the last rule at the left edge and the one before it, or for a list that has two of its own the one before those. */
function dialogOn(screen: Screen): Dialog | "unread" | null {
  const lines = linesOf(screen), end = lines.findLastIndex(Boolean), rules = lines.flatMap((line, at) => RULE.test(line) ? [at] : []), columns = Bun.stringWidth(lines[rules.at(-2) ?? 0] ?? "");
  if (rules.at(-1) !== end || rules.length < 2) return null;
  const inner = lines.slice(rules.at(-2)! + 1, end);
  if (inner[0] === " Plan review") return plan(inner.slice(1), columns);
  const parts = paragraphs(inner), keys = joined(parts.at(-1) ?? []);
  if (/^ctrl\+enter submit\b/.test(keys)) return "unread";
  if (/^enter submit +(?:shift\+enter\/ctrl\+j newline +)?esc cancel\b/.test(keys)) return parts.length > 1 ? words(parts, columns) : null;
  if (/^↑\/↓ select +enter +|^enter submit +esc back to options\b/.test(keys) && rules.length > 3) return choices(screen, lines, rules.slice(-4), columns);
  if (/^↑\/↓ select · Enter choose · Esc /.test(keys)) return setup(parts, columns);
  return /^up\/down navigate +enter select\b|^Enter: choose\b/.test(keys) ? list(parts, columns) : null;
}

/** Its ask tool: the question in Markdown, then the answers in a frame, and under that a line for own words once somebody went there. */
function choices(screen: Screen, lines: readonly string[], [top, from, to, end]: number[], columns: number): Dialog | "unread" | null {
  const colors = screen.split(/\r?\n/).map((row) => cells(row).slice(1).find(({ char }) => char.trim())?.color), isColored = colors.some(Boolean), room = columns - 4;
  const head = lines.slice(top! + 1, from), [above, below] = ["▲ more", "▼ more"].map((more) => head.includes(more)), isCut = above || below, under = paragraphs(lines.slice(to! + 1, end)), calls = callsIn(lines.slice(0, top));
  const inner = lines.slice(from! + 1, to).map((line) => new RegExp(`^${SIDE}(.*)${SIDE}$`).exec(line)?.[1]?.trimEnd()), title = asProse(paragraphs(head.filter((line) => !/^[▲▼] more$/.test(line))), columns - 2);
  if (!inner.every((line) => line !== undefined) || !title) return "unread";
  // it has as many lines as answers: where one of them takes more, others are out of sight, and it says which one of how many the pointer is on
  const place = /^ {2}\((\d+)\/(\d+)\)$/.exec(inner.at(-1) ?? ""), isFull = !place && ![OTHER, CLARIFIES].includes(inner.at(-1)?.slice(2).replace(/^\d+\. /, "") ?? "");
  const rows: { label: string; pointer: boolean; last: string }[] = [], isPointer = new RegExp(`^${POINTER} `);
  let color: string | undefined;
  for (const [at, line] of (place ? inner.slice(0, -1) : inner).entries()) {
    const pointer = isPointer.test(line), words = line.slice(2), last = rows.at(-1), own = colors[from! + 1 + at];
    // that one is told whole, and has its colour in all its lines
    if (last?.pointer && !pointer && (isFull || (place && (isColored ? own === color : Bun.stringWidth(last.last) + 1 + Bun.stringWidth(words.split(" ")[0]!) > room)))) {
      last.label = joined([last.label, words], room);
      last.last = words;
    } else rows.push({ label: words, pointer, last: words });
    if (pointer) color = own;
  }
  const pointed = rows.findIndex(({ pointer }) => pointer), some = /^\(\d+ selected\) /.test(title), ticked = new RegExp(`^(?:(${TICKED})|${FREE}) `);
  if (pointed < 0 || (isFull && rows.length !== 1)) return "unread";
  const read = (isInterview: boolean): { asks: Row[]; whole: string[] | null; other: number; cursor: number } | null => {
    // in an interview each answer has its number, and behind the one for own words stands one more
    const plain = (label: string, at: number | string): string => isInterview ? label.replace(new RegExp(`^(\\S+ )?${at}\\. `), "$1") : label, own = plain(rows[0]!.label, "\\d+");
    // where one of them takes all the room not even that is said: then only the call tells which one it is
    const isOwn = (label: string): boolean => isSame(label, own.replace(ticked, "")), call = isFull ? calls.findLast((labels) => labels.some(isOwn)) : undefined, behind = 1 + Number(isInterview);
    if (isFull && !call) return null;
    const cursor = call?.findIndex(isOwn) ?? (place ? Number(place[1]) - 1 : pointed), total = call ? call.length + Number(some) + behind : place ? Number(place[2]) : rows.length;
    const seen = Array.from({ length: total }, (_, at) => { const label = rows[at - cursor + pointed]?.label; return label === undefined ? null : plain(label, at + 1); }), other = total - behind, count = other - Number(some);
    const isAll = isInterview ? rows.every(({ label }, at) => new RegExp(`^(?:\\S+ )?${at + cursor - pointed + 1}\\. `).test(label)) && [null, CLARIFIES].includes(seen.at(-1)!) : true;
    if (count < 1 || !isAll || (seen[other] !== null && seen[other] !== OTHER)) return null;
    const isTicked = some || seen.some((label) => label !== null && ticked.test(label));
    const asks = seen.slice(0, count).map((label): Row => label === null ? { label } : isTicked ? { label: label.replace(ticked, ""), tick: Boolean(ticked.exec(label)?.[1]) } : { label });
    return { asks, other, cursor, whole: wholeIn(calls, asks, seen.some((label) => label !== null && RECOMMENDED.test(label))) };
  };
  // the numbers may be the agent's own: where the last rows are out of sight, the call has to tell how many answers there are
  const both = [read(false), read(true)].flatMap((one) => one ?? []), sure = both.length > 1 ? both.filter(({ whole }) => whole) : both;
  if (sure.length !== 1) return "unread";
  const [{ asks, whole, other, cursor }] = sure as [typeof sure[number]], many = some || asks.some(({ tick }) => tick !== undefined), done = some ? other - 1 : undefined, labels = asks.map(({ label }, at) => whole?.[at] ?? label ?? "…");
  const isPart = isCut || (!whole && labels.some((label) => label.endsWith("…") || OMITTED.test(label)));
  // which one of several it is stands behind the words, also while its keys are those of the line to write on
  const text = title.replace(LEFT, "").replace(many ? /^\(\d+ selected\) / : "", ""), which = / \((\d+\/\d+)\)$/.exec(text)?.[1];
  return {
    asked: { text: `${above ? "… " : ""}${which ? text.slice(0, -which.length - 3) : text}${below ? " …" : ""}`, about: null, ...leftIn(title), ...which ? { place: which } : {}, ...isPart ? { cut: true } : {}, many, write: true, prose: true, options: optionsOf(labels) },
    rows: asks, cursor, other, done, own: /^enter submit /.test(joined(under.at(-1)!)) ? ownIn(under.slice(0, -1).flat()) : undefined,
  };
}

/** The answers of each question in the calls that stand above the dialog, all of them told whole there, the last question's last. */
function callsIn(above: readonly string[]): string[][] {
  const all: { labels: string[]; indent: number }[] = [];
  let open = false;
  for (const line of above) {
    const [, before, label] = new RegExp(`^( +(?:${SIDE} +)?(?:├─|└─|\\|--|'--) ${FREE} )(\\S.*)$`).exec(line) ?? [];
    if (label) {
      if (open) all.at(-1)!.labels.push(label); else all.push({ labels: [label], indent: before!.length });
      open = true;
    } else if (open && line.trim() && !line.slice(0, all.at(-1)!.indent).replace(/[│|]/g, "").trim()) all.at(-1)!.labels.push(`${all.at(-1)!.labels.pop()} ${line.trim()}`);
    else open = false;
  }
  return all.map(({ labels }) => labels);
}

/** In the midst of a very long one it leaves out rows. */
const OMITTED = / ?… \d+ wrapped rows omitted … ?/;
function isSame(whole: string, shown: string): boolean {
  const [begins, ends] = shown.replace(RECOMMENDED, "").split(OMITTED) as [string, string?];
  return ends !== undefined ? whole.startsWith(begins) && whole.endsWith(ends) : begins.endsWith("…") ? whole.startsWith(begins.slice(0, -1).trimEnd()) : whole === begins;
}

/**
 * These answers as their call has them; null where it is not on the screen. `known`: the one it recommends is seen, which
 * only the dialog says: else one that is cut may be it, and ends with `…` still.
 */
function wholeIn(calls: readonly (readonly string[])[], rows: readonly Row[], known: boolean): string[] | null {
  const isWhole = ({ label }: Row): boolean => label !== null && !label.endsWith("…") && !OMITTED.test(label);
  const found = calls.findLast((labels) => labels.length === rows.length && labels.every((label, at) => rows[at]!.label === null || isSame(label, rows[at]!.label!)));
  return rows.every(isWhole) || !found ? null : found.map((label, at) => isWhole(rows[at]!) ? rows[at]!.label! : known ? label : `${label}…`);
}

const ownIn = (lines: readonly string[]): string[] => { const own = lines.map((line) => line.slice(2).replace(/▏$/, "").trim()); return own.some(Boolean) ? own : []; };

/** What its own commands, a hook or an extension of the person's ask: words, and one of some answers. */
function list(parts: readonly string[][], columns: number): Dialog | null {
  const at = parts.findLastIndex((part) => part.some((line) => new RegExp(`^ ${POINTER} \\S`).test(line)));
  if (at !== parts.length - 2 || at < 1) return null;
  const rows: { label: string; pointer: boolean }[] = [];
  for (const line of parts[at]!) {
    const [, pointer, label] = new RegExp(`^ (${POINTER}| ) (\\S.*)$`).exec(line) ?? [];
    // what had no room goes on a column further out
    if (label) rows.push({ label, pointer: pointer !== " " }); else if (rows.length > 0) rows.at(-1)!.label = joined([rows.at(-1)!.label, line]); else return null;
  }
  // of more than a dozen it shows a part
  if (/^\(\d+\/\d+\)$/.test(rows.at(-1)!.label)) return null;
  const [text, ...more] = parts.slice(0, at).map((part) => unwrapped(part, columns - 2).join("\n")).join("\n\n").split("\n");
  const about = more.join("\n").trim();
  return pointed({ text: text!.replace(LEFT, ""), about: about.replace(LEFT, "") || null, ...leftIn(about || text!), many: false, write: false, options: optionsOf(rows.map(({ label }) => label)) }, rows);
}

/** What it asks before it begins: the language, and whether it may look at what other agents left here. The answers begin at the left edge, each with a word on it. */
function setup(parts: readonly string[][], columns: number): Dialog | null {
  const rows: { label: string; pointer: boolean; more: string[] }[] = [];
  for (const line of parts.at(-2)!) {
    const [, pointer, label] = new RegExp(`^(${POINTER}| ) (\\S.*)$`).exec(line) ?? [];
    if (label) rows.push({ label, pointer: pointer !== " ", more: [] }); else if (rows.length > 0) rows.at(-1)!.more.push(line); else return null;
  }
  const [text, ...more] = parts.slice(0, -2).map((part) => unwrapped(part, columns).join("\n")).join("\n\n").split("\n");
  return !text ? null : pointed({ text, about: more.join("\n").trim() || null, many: false, write: false, options: rows.map(({ label, more }, at) => ({ id: String(at + 1), label, detail: joined(more, columns - 4) || null })) }, rows);
}

function pointed(asked: Asked, rows: readonly { label: string; pointer: boolean }[]): Dialog | null {
  return rows.filter(({ pointer }) => pointer).length === 1 ? { asked, rows: rows.map(({ label }) => ({ label })), cursor: rows.findIndex(({ pointer }) => pointer) } : null;
}

/** A line to write on, with nothing to choose. */
function words(parts: readonly string[][], columns: number): Dialog {
  const line = parts.findIndex((part) => /^> ?/.test(part[0]!)), [text = "", ...more] = parts.slice(0, line < 0 ? -1 : line).map((part) => unwrapped(part, columns - 2).join("\n")).join("\n\n").split("\n");
  return { asked: { text: text.replace(LEFT, ""), about: more.join("\n").replace(LEFT, "").trim() || null, ...leftIn([text, ...more].join("\n").trim()), many: false, write: true, options: [] }, rows: [], cursor: 0, own: line < 0 ? [] : ownIn(parts.slice(line, -1).flat()) };
}

/** What can be done with a plan: in one row, or in a narrow pane one under the other. */
const ACTIONS = ["Approve and execute", "Approve and compact context", "Approve and keep context", "Refine plan"];
/** The plan as its file has it, each line behind its number: what had no room goes on behind the same one. */
function plan(inner: readonly string[], columns: number): Dialog | "unread" {
  const [, from, to, all] = /^ (\d+)-(\d+)\/(\d+) {2}s:source line\b/.exec(inner.at(-1) ?? "") ?? [], gap = inner.lastIndexOf(""), acts = inner.slice(gap + 1, -1).join("  ");
  // where the row of them is cut nobody sees which one the pointer is on, and of a long plan only a part is there
  if (!all || from !== "1" || to !== all || acts.replace("▶", " ").trim().split(/ {2,}/).join() !== ACTIONS.join()) return "unread";
  const source: string[] = [];
  let number = "", room = 0;
  for (const line of inner.slice(0, gap)) {
    const [, before, no, words] = /^( +(\d+) [│|]) ?(.*)$/.exec(line) ?? [];
    if (no === undefined) return "unread";
    // a blank where it broke the line stands at the beginning of the next one, or unseen at the end of this
    const last = no === number ? source.pop()! : "", isOne = no !== number || words!.startsWith(" ") || room === 0;
    source.push(last + (isOne ? "" : " ") + words!);
    [number, room] = [no, Math.max(0, columns - 3 - before!.length - Bun.stringWidth(words!))];
  }
  const pointer = /▶ (.*?)(?: {2}|$)/.exec(acts)?.[1];
  return {
    asked: { text: "Plan review", about: source.join("\n").trim() || null, many: false, write: false, options: optionsOf(ACTIONS) },
    rows: ACTIONS.map((label) => ({ label })), cursor: ACTIONS.findIndex((name) => name === pointer), keys: { back: "left", on: "right", into: "tab" },
  };
}

export function question(screen: Screen): Asked | null {
  const dialog = dialogOn(screen);
  return dialog === "unread" ? UNREADABLE : dialog?.asked ?? null;
}

/** Whether that stands there. A paste of more than ten lines, or of a thousand signs, stands there by their number. */
function holds(own: readonly string[], text: string): boolean {
  const [, lines, signs] = own.length === 1 ? /^\[paste #\d+ (?:\+(\d+) lines|(\d+) chars)\]$/.exec(own[0]!) ?? [] : [];
  return lines ? Number(lines) === text.split("\n").length : signs ? Number(signs) === text.length : showsText(own, text);
}

export function press(screen: Screen, { options: ids, text }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog || dialog === "unread") return null;
  const { asked, rows, cursor, other, done, own, keys = { back: "up", on: "down", into: "enter" } } = dialog, chosen = ids.map((id) => asked.options.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;
  const at = JSON.stringify([asked.place ?? "", cursor, rows.map(({ tick }) => tick ?? null), own ?? null]);
  const to = (row: number, key: string, last?: true): Press => row === cursor ? { at, key, ...last ? { last } : {} } : { at, key: row > cursor ? keys.on : keys.back };
  // the pointer is not among them yet
  if (cursor < 0) return { at, key: keys.into };
  const wrong = asked.many ? rows.findIndex(({ label, tick }, row) => label !== null && tick !== chosen.includes(row)) : -1;
  if (own) {
    // back to the answers
    if (!text || wrong >= 0) return other === undefined ? null : { at, key: "esc" };
    return own.length === 0 ? { at, text } : holds(own, text) ? { at, key: "enter", last: true } : null;
  }
  if (wrong >= 0) return to(wrong, "enter");
  // a tick that is out of sight is seen from the last rows, which are short: there all of them have room
  if (asked.many && rows.some(({ label }) => label === null)) return cursor < other! ? { at, key: keys.on } : null;
  if (text) return to(other!, "enter");
  return asked.many ? done === undefined ? null : to(done, "enter", true) : to(chosen[0]!, "enter", true);
}

/** What waits stands over the line that says how to edit it, each with its first line only: what it reads on its way first, then what it does after. */
export function waiting(screen: Screen): string[] {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => /^ (?:└|`-) .+ to select\/edit\/reorder$/.test(line)), found: string[] = [];
  for (let at = end - 1; at >= 0; at--) {
    const words = /^ (?:Steer|Queued): (.*)$/.exec(lines[at]!)?.[1];
    if (words === undefined) break;
    found.unshift(words);
  }
  return found;
}

export const queued = (screen: Screen): number => waiting(screen).length;

/** ` ⠼ Background: 2 subagents, 1 monitor…` it says at rest while something goes on that it waits for. */
export const background = {
  shown(screen: Screen): boolean | null {
    const lines = linesOf(screen), found = box(lines);
    return found && lines.slice(Math.max(0, found.top - 8), found.top).some((line) => /^ \S Background: \d+ .+…$/.test(line));
  },
};

/** Its head stands over each conversation, and each thing that somebody said there stands under the name of who did. */
const HEAD = /^[╭+][─-]+ gjc v\d/, SAID = /^ (?:user|gajae|\[skill\] .+|(?:shell|python) · .+)$/;
/** What it says where it has no model to ask: nothing is written then of a first message. */
export const fails = (terminal: string): boolean => /^ (?:✘ )?Error: /m.test(terminal);
export function unsaid(terminal: string): string | null {
  const lines = linesOf(terminal), since = lines.slice(lines.findLastIndex((line) => HEAD.test(line)));
  return HEAD.test(since[0] ?? "") && input(terminal) !== null && !since.some((line) => SAID.test(line)) && !fails(since.join("\n")) ? since.join("\n") : null;
}

const LEVELS: Readonly<Record<string, string>> = { off: "off", min: "minimal", low: "low", med: "medium", high: "high", xhi: "xhigh", xhigh: "xhigh", max: "max" };
/** ` ⬢ opus · ◑ low · 0.6% / 🗺 Plan / …` stands over its line. Its record says only now and then how hard it thinks. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const lines = linesOf(screen), foot = (lines[(box(lines)?.top ?? 0) - 1] ?? "").trim().split(" / "), [model = "", ...rest] = foot[0]!.split(/ [·-] /);
  const id = /^(?:⬢|\uec19|\[M\]) (\S+)/.exec(model)?.[1], level = rest.map((word) => LEVELS[word.replace(/^\S+ |^\[|\]$/g, "")]).find(Boolean);
  return id && id !== "no-model" ? { ...withFooter(recorded ?? {}, undefined, id, level), plans: foot.some((part) => /^(?:🗺|\uf2d2|plan) Plan\b/.test(part)) } : recorded ?? {};
}
