import type { Runs } from "../../wire/v1.ts";
import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { fullOf } from "../pi/models.ts";
import { asProse, type Cell, cells, isNamed, joined, linesOf, paragraphs, SENDS, showsText, UNREADABLE, unwrapped } from "../screen.ts";
import { answersIn, type Box, boxOn, END, endsOver, POINTER, type Row } from "./box.ts";

/** A question, and how it stands. */
interface Dialog {
  asked: Asked;
  ticks: boolean[];
  /** The answers, then the line for own words, then the button of the 18.x box. */
  cursor: number;
  /** What stands in the line for own words, while the pointer is there. */
  own: string[] | null;
  /** Somebody's words in that line go along with the ticks. */
  kept?: true;
  /** Keys that take an answer where it is not Enter on its row. */
  keys?: string[];
  /** Those that move the pointer and take the row it is at, where the screen says other ones than usual. */
  by?: { up: string; down: string; take: string };
}

const POINTED = new RegExp(`^${POINTER} (.*)$`);
const OTHER = /^Other(?: \(type your own\)$|: ?(.*)$)/;
const options = (labels: readonly string[], details: readonly (string | null)[] = []): Asked["options"] =>
  labels.map((label, at) => ({ id: String(at + 1), label, detail: details[at] ?? null }));
const one = { many: false, write: false, ticks: [], own: null };

function dialogOn(screen: Screen): Dialog | null {
  const box = keysOn(screen), unread = { ...one, asked: UNREADABLE, cursor: 0 };
  if (!box?.title) return box && isApproval(box) ? unread : null;
  // it waits all the same where the pane has no room for its name or all of its keys, one of them does two things, or others answer it, as while words stand in omp's line
  if (box.title.startsWith("Allow tool: ")) return (box.title.endsWith("…") ? null : approval(box)) ?? unread;
  if (box.title.startsWith("Custom answer: ")) return words(box);
  return /^Ask\b/.test(box.title) ? box.parts.length === 1 ? form(box) : ask(box) : null;
}

/** The keys that omp writes in words, as caps or by the icons of a Nerd Font, by what the runtime calls them. */
const NAMED: Readonly<Record<string, readonly string[]>> = { up: ["↑", "Up"], down: ["↓", "Down"], enter: ["⏎", "Enter", "\u{f0311}"], space: ["␣", "Space", "\u{f1050}"], tab: ["⇥", "Tab", "\u{f0312}"] };
/** The same for letters; null for a key that not every terminal hands on alike. */
function keyOf(drawn: string): string | null {
  const held = /^(?:Ctrl\+|⌃|\u{f0634} )([A-GKLN-Z])$/u.exec(drawn)?.[1];
  return Object.keys(NAMED).find((key) => NAMED[key]!.includes(drawn)) ?? (held ? `ctrl+${held.toLowerCase()}` : /^[a-z]$/.test(drawn) ? drawn : null);
}
/** What the keys of an approval do. Its row is cut where the pane ends, but not before all of those are told that approve. */
const KEYS = /^(\S.*?)\/(\S.*?) choose · (\S.*?) select · (\S.*?) (?:approve(?: · (\S.*?) (?:d[a-z]*|…))?|(?:a[a-z]*)?…)/;
/** What omp leaves out of a call: the end of a row, the rest of a long text or some parts of a command, for all of which dots stand, and each change and each helper but the first. 18.10 has only the number of the lines. */
const OMITS = /…|(?:^|· )\+\d+ more (?:op|task)s?(?: ·|$)|\b\d+ lines? in the tool call$/;
/** It puts the second line right behind a first one that ends in a colon. Behind a comment, or the command that does nothing, that would read as if it did not run. */
const JOINS = /(?:^|· )(?:Command|Code): (?:.*[\s;&|(])?(?:(?:#|\/\/).*)?: \S/;

const isMore = (one: string): boolean => /^\+\d+ ?(?:m[\w ·]*)?…?$/.test(one);
/** What omp says itself beside what the calls of a tool were given: how many more parts of a command there are, first of all a language by its other name, how many more changes or helpers, and which helpers. Any other row that reads so is of the call. */
const SAYS = new Map<string, (one: string, at: number) => boolean>([
  ["bash", (one) => /^ {2}… \(\d+ more segments?\)$/.test(one)], ["eval", (one, at) => at === 0 && one.startsWith("Language: ")], ["ast_edit", isMore], ["task", (one) => isMore(one) || one.startsWith("Batch agents: ")],
]);
/**
 * What of its rows is of the call itself: another one may be alike in all that is left out here. omp names each detail, puts them behind each other, where the pane may cut the last
 * name, says of each part of a command whether it may run, and has dots for what it leaves out.
 */
const ofCall = (tool: string, rows: readonly string[]): string => rows.flatMap((row) => tool === "bash" ? [row] : row.split(" · ")).filter((one, at, all) => !SAYS.get(tool)?.(one, at) && !(rows.length === 1 && at === all.length - 1 && /^[A-Z][\w -]*:?…$/.test(one)))
  .map((one) => tool === "bash" ? one.replace(/^Command: ?/, "").replace(/^ {2}[✓?] (.*?)(?: \([^()]*\))?$/, "$1") : one.replace(/^[A-Z][\w -]{0,30}: ?/, ""))
  .flatMap((row) => row.split(/\[…\d+ch(?: elided…\])?|(?:^|(?<=ch ))elided…\]|…/)).map((row) => row.trim()).filter(Boolean).join("\n");

/** Whether a tool may run. */
function approval({ title: named, parts: [body = [], keys = []], columns }: Box): Dialog | null {
  // where only its own keys answer, nothing is said of one that takes a row
  const [, ...told] = KEYS.exec(joined(keys)) ?? [], pressed = told.slice(0, 3), [up, down, take] = pressed.map(keyOf), [approve = "", deny = ""] = told.slice(3);
  // omp asks whether a key approves or denies before it moves or takes a row by it, and whether it moves before it takes one, and somebody may have given one key two of these
  if (!up || !down || !take || new Set([up, down, take]).size < 3 || [...approve.split("/"), deny].some((key) => pressed.includes(key))) return null;
  // its answers stand last, a row each: Deny, over that what allows for the session, where there is such a thing, and this once. Over these may stand what allows more, under a tick
  // box that says whether for good, which is no answer itself. A command may have lines that read like any of them
  const end = body.length - 1, once = [end - 1, end - 2].find((at) => /^. Approve(?: Once)?$/.test(body[at] ?? "")) ?? -1;
  const box = body[once]?.endsWith("Once") ? body.findLastIndex((line, at) => at < once && /^. (?:\S|\[[ x]\]) Remember across\b/.test(line)) : -1, first = box < 0 ? once : box + 1;
  if (once < 0 || body[end]!.slice(2) !== "Deny") return null;
  // how many seconds are left may stand behind its name
  const title = named.replace(/ \(\d+s\)$/, ""), session = `Approve ${title.slice("Allow tool: ".length)} for this session`;
  // what has no room of an answer may be left out without a sign
  const rows = body.slice(box < 0 ? first : box).map((line) => ({ pointer: POINTED.test(line), label: line.slice(2) })).map(({ pointer, label }) => ({ pointer, label: Bun.stringWidth(label) + 2 < columns ? label : session.startsWith(label) ? session : label.replace(/…?$/, "…") }));
  // how many more files there are in a folder that an answer is about is no part of the call
  const before = body.slice(0, box < 0 ? first : box), cut = before.some((line) => /[█│]$/.test(line) || JOINS.test(line) || (OMITS.test(line) && !/^ {2}… \d+ more$/.test(line)));
  // over the call stands where the tool is from, and why it asks; under it, what is in the folder that one of the answers is about
  const said = before.map((line) => line.replace(/ ?[█│]$/, "")), from = said.findIndex((line) => !/^(?:Origin|Reason): /.test(line)), notes = said.slice(0, from < 0 ? undefined : from), rest = said.slice(notes.length);
  const tool = title.slice("Allow tool: ".length), folder = rows.some(({ label }) => /^(?:Always )?Approve Directory: /.test(label)) ? rest.findLastIndex((line) => line.startsWith("Folder: ")) : -1, own = folder < 0 ? rest : rest.slice(0, folder);
  const beside = [...notes, ...rest.slice(own.length)].join("\n"), part = ofCall(tool, own), isUntold = tool === "bash" && !part, called = { tool, part: part || (isUntold || own.some(Boolean) ? "…" : ""), ...beside && { beside } };
  const words = rest.join("\n").replace(/^Command:\s/, "").replace(/ ?…$/, ""), about = [...notes, words].filter(Boolean).join("\n");
  const dialog = pointed({ text: title, about: about || null, ...notes.length > 0 && tool === "bash" && /^Command: /.test(rest[0] ?? "") ? { command: words } : {}, called, ...cut || isUntold ? { cut: true } : {}, many: false, write: false, options: options(rows.slice(Number(box >= 0)).map(({ label }) => label)) }, rows);
  return dialog && { ...dialog, cursor: dialog.cursor - Number(box >= 0), by: { up, down, take } };
}

/** The questions of omp 18: a page for each, the answers under a line, and a page with a button at the end. */
function ask({ parts: [heading = [], body = [], keys = []], columns }: Box): Dialog | null {
  // over it stand the names of all its questions, set in, in as many rows as they need, and last where the answers go in. Each has 16 columns at most, and four blanks before the next: a line of the question that is set in may end in that word too
  const from = heading.findIndex((line) => !line.startsWith(" ")), over = heading.slice(0, from < 0 ? undefined : from), isNames = (line: string): boolean => /^(?: | {3})\S/.test(line) && line.trim().split(/ {4}/).every((name) => Bun.stringWidth(name) <= 16);
  const tabs = over.findLastIndex((line, at) => line.trim().split(/ {4}/).at(-1) === "Submit" && over.slice(0, at + 1).every(isNames)) + 1;
  // four rows of it are there, and dots behind these where it goes on
  const words = heading.slice(tabs), isPart = words.at(-1)?.endsWith("…"), text = asProse(paragraphs(words), columns).replace(/ {2,}…$/, " …"), hints = joined(keys);
  if (!/(?:⏎|Enter|\u{f0311}) \w/u.test(hints) || !text) return null;
  const { head, rows, tail } = answersIn(body);
  if (text === "Review answers") {
    const button = body.findLastIndex((line) => POINTED.test(line));
    return button < 0 ? null : { ...one, cursor: 0, asked: { text, about: body.slice(0, button).join("\n").trim() || null, many: false, write: false, options: options(["Submit"]) } };
  }
  // its last answer opens a box to write in, so without it some are out of sight
  if (head.some(Boolean) || tail.some(Boolean) || !OTHER.test(rows.at(-1)?.label ?? "")) return null;
  // a name goes on right under its first row. Further in stand two rows of what that answer is: of more only a key tells, where there is room for its name. Then comes what it would look like
  const many = rows[0]!.many, isAll = !/ expand\b|…$/.test(hints), told = rows.map(({ label, more }) => {
    const under = more.filter((line) => /^ {5}/.test(line)), looks = under.findIndex((line) => /^ {6}│ /.test(line)), about = looks < 0 ? under : under.slice(0, looks), isCut = about.length > 1 && !isAll, says = joined(about, columns - 6);
    return { label: joined([label, ...more.filter((line) => !under.includes(line))], columns - 4), detail: isCut ? says.replace(/…?$/, "…") : [says, joined(under.slice(about.length))].filter(Boolean).join(" ") || null, isCut };
  });
  const asked: Asked = { text, about: null, ...isPart || told.some(({ isCut }) => isCut) ? { cut: true } : {}, many, write: false, prose: true, options: options(told.map(({ label }) => label), told.map(({ detail }) => detail)) };
  return pointed(asked, rows, many ? rows.map(({ taken }) => taken) : []);
}

/** The box omp 18 opens for own words. */
function words({ title, parts }: Box): Dialog | null {
  const lines = parts.flat().filter(Boolean), first = lines.findIndex((line) => /^> ?/.test(line)), end = lines.findIndex((line) => /\bsubmit\b.*\bcancel\b/.test(line));
  if (first !== 0 || end < 1) return null;
  const own = lines.slice(0, end).map((line) => line.replace(/^> ?/, "").trim());
  return { ...one, cursor: 0, own: own.some(Boolean) ? own : [], asked: { text: title.replace(/^Custom answer: /, ""), about: null, many: false, write: true, prose: true, options: [] } };
}

/** The form of omp 19: all its questions under each other, and only the one the pointer is in unfolded. */
function form({ parts: [rows = []], scrolls, columns }: Box): Dialog | null {
  const pointers = rows.flatMap((row, at) => POINTED.test(row) ? [at] : []), at = pointers[0]!;
  // a note that is being written has the keys
  if (rows.some((row) => /^ +Note for .*\benter save\b/.test(row))) return null;
  const start = rows.findLastIndex((row, line) => line < at && !row) + 1, next = rows.findIndex((row, line) => line > at && !row), end = next < 0 ? rows.length : next;
  const block = rows.slice(start, end).map((row) => row.replace(/ {2}✎ \S.*$/, ""));
  const before = paragraphs(rows.slice(0, start)), folded = (part: readonly string[]) => /^[✓○!] \S/.test(part[0]!);
  const intro = before.slice(before.findLastIndex(folded) + 1).map((part) => unwrapped(part, columns).join("\n"));
  const asked = (head: readonly string[], more: Omit<Asked, "text" | "about">, now: string[] = []): Asked => {
    const lines = unwrapped(head, columns), text = lines.pop() ?? more.options[0]?.label ?? "";
    return { text, about: [...intro, ...lines, ...now].join("\n\n") || null, prose: true, ...more };
  };
  const line = POINTED.exec(rows[at] ?? "")?.[1] ?? "";
  if (/^Submit\b/.test(line) && end - start === 1 && pointers.length === 1) {
    return { ...one, cursor: 0, asked: { ...SENDS, about: [...before.map((part) => part.join("\n")), line.slice(6).trim()].filter(Boolean).join("\n\n") || null, options: options(["Submit"]) } };
  }
  const { head, rows: answers, tail } = answersIn(block);
  if (answers.length > 0 && pointers.length === 1) {
    const other = answers.length > 2 && OTHER.test(answers.at(-1)!.label) ? answers.pop()! : null;
    // some of its answers are above or below what shows
    if (scrolls && (start === 0 && head.length === 0 || end === rows.length && !other) || !answers.some((row) => row.pointer) && !other?.pointer) return null;
    const many = answers[0]!.many, labels = answers.map(({ label, more }) => joined([label, ...more], columns - 4).split(" — "));
    const typed = other && [OTHER.exec(other.label)![1]!, ...other.more], own = !typed || /^(?: |type your own$)/.test(typed[0]!) || !typed[0] ? [] : typed;
    const dialog = pointed(asked(head, { many, write: other !== null, options: options(labels.map(([label]) => label!), labels.map(([, ...detail]) => detail.join(" — ") || null)) }, tail.map((row) => row.trim())),
      other ? [...answers, other] : answers, many ? answers.map(({ taken }) => taken) : []);
    return dialog && { ...dialog, own: other?.pointer ? own : null, ...many && other?.taken ? { kept: true as const } : {} };
  }
  const value = block.slice(at - start + 1).filter((row) => /^ {2}[│|]/.test(row)).map((row) => row.slice(4));
  const picked = /^‹ (.*) › {2}\S+\/\d+(?: \*)?$/, [, now] = picked.exec(line) ?? picked.exec(value[0] ?? "") ?? [];
  // its name stands beside the pointer, and what it asks over it, where it says more than a name
  const label = [...now !== undefined && picked.test(line) ? [] : [line.replace(/ {2}\S.*$/, "").replace(/ \*$/, "")], ...block.slice(0, at - start)];
  if (now !== undefined) {
    const list = block.slice(at - start + 1).flatMap((row) => { const [, pointer, label] = new RegExp(`[│|] (${POINTER}| ) (.*?)(?: ✓)? *[│|]`).exec(row) ?? []; return label ? [{ pointer: pointer !== " ", label: label.trim() }] : []; });
    if (list.length > 0) return /[↑↓]/.test(block.join("")) ? null : pointed(asked(label, { many: false, write: false, options: options(list.map(({ label }) => label)) }), list);
    return { ...one, cursor: 0, keys: ["enter", "space"], asked: asked(label, { many: false, write: false, ours: ["Show all choices"], options: options([now, "Show all choices"]) }) };
  }
  if (pointers.length === 0 || value.length === 0) return null;
  const limits = / {2}(\S.*)$/.exec(line)?.[1], wrong = block.at(-1)!.startsWith("    ") ? block.at(-1)!.trim() : null;
  while (value.length > 1 && !value.at(-1)) value.pop();
  return { ...one, cursor: 0, own: value[0]!.startsWith(" ") || value.join("") === "" ? [] : value, asked: asked(label, { many: false, write: true, options: [] }, [limits ?? "", wrong ?? ""].filter(Boolean)) };
}

function pointed(asked: Asked, rows: readonly Pick<Row, "pointer" | "label">[], ticks: boolean[] = []): Dialog | null {
  const cursor = rows.findIndex(({ pointer }) => pointer);
  return cursor < 0 || rows.filter(({ pointer }) => pointer).length > 1 ? null : { asked, ticks, cursor, own: null };
}

export const question = (screen: Screen): Asked | null => dialogOn(screen)?.asked ?? null;

export function press(screen: Screen, { options: ids, text }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked, ticks, cursor, own, kept, keys, by: { up, down, take } = { up: "up", down: "down", take: "enter" } } = dialog, write = asked.options.length;
  const at = JSON.stringify([cursor, ticks, own]);
  const chosen = ids.map((id) => asked.options.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;
  const to = (row: number, key: string, last?: true): Press => row === cursor ? { at, key, ...last ? { last } : {} } : { at, key: row > cursor ? down : up };
  if (keys) return { at, key: keys[chosen[0]!]!, last: true };
  const other = asked.many ? ticks.findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  if (other >= 0) return to(other, "space");
  // on the row for own words Enter opens a line to write on
  if (asked.many && !text && OTHER.test(asked.options[cursor]?.label ?? "Other: ")) return { at, key: "up" };
  if (!text) return kept ? null : asked.many ? { at, key: "enter", last: true } : to(chosen[0]!, take, true);
  if (!own) return to(write, "enter");
  // a number or a name may stand there from the start
  return own.length === 0 ? { at, text } : showsText(own, text) ? { at, key: "enter", last: true } : own.length === 1 && write === 0 ? { at, key: "ctrl+u" } : null;
}

const isRule = (line = ""): boolean => /^(?:─{8,}|-{8,})$/.test(line);
/** What its status has before how full the conversation is, or the size of its window alone: the usual sign, that of a Nerd Font, or a plain one. */
const CHIP = /◫|(?:\ue70f|ctx:) \d/;
/**
 * Where omp's line to write on stands at the end of these: words go from the row `from` to before `to`, and all from `top` on is part of it.
 * It has eight shapes, with the status over it or under it. The right end of that may be docked on the rule over it. Whoever
 * has omp draw with plain signs has frames and rules of `+-|`.
 */
function lineOn(lines: readonly string[]): { top: number; from: number; to: number } | null {
  // near the end, or with nothing under it but the rest of a long text
  const lowest = (begins: RegExp, end = lines.length): number => {
    const at = lines.findLastIndex((line, at) => at < end && begins.test(line));
    return at >= lines.length - 12 || lines.slice(at + 1, end).every((line) => !line || line.startsWith("  ")) ? at : -1;
  };
  // a box of plain signs begins as its last row does, but has a name there and a rule behind that
  const bow = lowest(/^╰─(?: |$)|^\+- (?:.*[^-])?-\+$/), last = lines.length - 1;
  // the rows of a box over its last one stand between its sides
  if (bow > 0) return { top: lines.findLastIndex((line, at) => at < bow && !/^[│|]/.test(line)), from: bow, to: last + 1 };
  const isTop = (at: number): boolean => isRule(lines[at]) || (/^(?:─{4,}[^─].*─|-{4,}[^-].*-)$/.test(lines[at] ?? "") && lines[at + 1]!.startsWith("❯"));
  const end = lines.findLastIndex((line, at) => at < last && line !== "");
  let from = isRule(lines[end]) ? -1 : lowest(/^[❯▎▐]/, last), to = last, top = from;
  if (isRule(lines[end])) { top = lines.findLastIndex((_, at) => at < end && isTop(at)); from = top + 1; to = end; } else {
    // these two stand before each of its rows
    while (/^[▎▐]/.test(lines[from] ?? "") && lines[from - 1]?.[0] === lines[from]![0]) from--;
    top = isTop(from - 1) ? from - 1 : from;
  }
  return top >= 0 && (CHIP.test(lines[last]!) || / · .*\d%\//.test(lines[last]!) || (top < from && (CHIP.test(lines[top]!) || /\d%\//.test(lines[top]!)))) ? { top, from, to } : null;
}

/**
 * Where the list of commands begins that is open while the name of one is written, or -1. Its first row has the pointer, and stands right
 * under the name, or under the lower one of two rules around that.
 */
const listAt = (lines: readonly string[]): number => lines.findLastIndex((line, at) => /^[❯\uf054>] /.test(line) && !lines.slice(at).some(isRule)
  && (isRule(lines[at - 1]) ? /^(?:─{4,}.*─|-{4,}.*-)$/.test(lines[at - 3] ?? "") && /^(?:❯ | )\/\S*$/.test(lines[at - 2]!) : /^(?:(?:╰─|[❯▎▐]) \/\S*(?: +(?:─╯|▌))?|\+- \/\S* +-\+)$/.test(lines[at - 1] ?? "")));
/** `Agent.takes`. A sign without a letter may stand before the name, or `[M]`. One that it has is its own best match, and so is one that is begun. Since 19.3.0 a paste opens that list no more. */
export function takes(screen: Screen, name: string, isWhole: boolean): number | null {
  const lines = linesOf(screen), at = isWhole ? -1 : listAt(lines);
  if (at < 0) return null;
  const [first = "", next = ""] = lines[at]!.slice(1).trim().split(/ +/), shown = /^(?:[^\p{L}\p{N}]+|\[.*\])$/u.test(first) ? next : first;
  // of `skill:deploy` the last part is enough
  return Number(isNamed(shown, name, false) || shown.endsWith(`:${name}`));
}
/** Whether the row `at` is of the list that begins at `list`. Such a row begins with the pointer or two blanks, and the status, which may stand under them, with one. */
const isListed = (line: string, at: number, list: number): boolean => list >= 0 && at >= list && /^(?:[❯\uf054>]| ) /.test(line);
/** The box that has the keys. */
const keysOn = (screen: Screen): Box | null => boxOn(linesOf(screen), (under) => { const list = listAt(under); return lineOn(under.filter((line, at) => !isListed(line, at, list)))?.top; });
/** By the keys of an approval, which have a row for themselves under its answers. A narrow pane cuts the last ones. */
const isApproval = ({ parts }: Box): boolean => parts.at(-1)!.length === 1 && /\b(?:approve|deny)\b|^\S+\/\S+ choose\b/.test(parts.at(-1)![0]!);
const CLOSES = /⎋|\bEsc\b|\u{f12b7}/iu;
/** A box that closes with a key has the keys. Where its title is over what is in sight there is something to choose or to close in it, unlike in a question that was answered. */
const hasKeys = (box: Box): boolean => /^(?:Ask|Allow tool|Custom answer)\b/.test(box.title) || CLOSES.test(box.parts.at(-1)!.at(-1) ?? "") || (!box.title && box.parts.flat().some((row) => POINTED.test(row) || row === "  Submit" || CLOSES.test(row)));
/** Its status begins with omp's own sign, another one in each of its three sets, behind the frame of a box or the round end of a band. */
const SIGN = /^(?:[╭+][─-]+|\ue0b6)? *(?:π|\u{f0d57}|pi(?=[ -]))/u;
/** In its place omp 19 has another one while a form of it waits, which may be over what is in sight, or hidden: it has the keys all the same. */
const WAITS = /^(?:[╭+][─-]+|\ue0b6)? *[❓\uf059?](?:-\S+)? \d+[smh]\b/u;
/** The faint colour that this has while it rests: a hint has it too, and all that omp proposes. */
function faintIn(row: readonly Cell[] = []): string | undefined {
  const sign = SIGN.exec(row.map(({ char }) => char).join(""))?.[0];
  return sign && row[Array.from(sign).length - 1]!.color;
}

/** What it draws beside a row of its line: `│ │` or `╰─ ─╯` of a box, `▐ ▌`, or a sign; and with plain signs, whose `| |` may be somebody's own in any other line. */
const EDGES = /^(?:│(.*)│|▐(.*?)▌?|(?:╰─|[❯▎])(.*?)(?:─╯)?)$/, PLAIN_EDGES = /^(?:\|(.*)\||\+-(.*)-\+)$/;
/**
 * The rows of its line without what is omp's own there: a hint at the right, and what it proposes to say next, or how a word may
 * go on, in the faint colour of the sign the status starts with, its list of commands, and a cursor that it draws itself, in the
 * terminal's own colour. null where the line is not on the screen.
 */
function rowsOn(screen: Screen): string[] | null {
  const box = keysOn(screen);
  if (box && hasKeys(box)) return null;
  const all = screen.trimEnd().split(/\r?\n/).map((row) => cells(row).filter(({ char, dim, color }) => !dim && (char !== "▏" || color)));
  const words = (row: readonly Cell[]) => row.map(({ char }) => char).join("").trimEnd(), lines = all.map(words), list = listAt(lines);
  const rows = all.filter((_, at) => !isListed(lines[at]!, at, list)), at = lineOn(rows.map(words));
  if (!at || endsOver(lines, at.top)) return null;
  const isUnder = at.to === rows.length, from = isUnder ? at.top + 1 : at.from, status = rows.at(isUnder ? at.top : -1)!, faint = faintIn(status);
  if (WAITS.test(words(status))) return null;
  const isPlain = isUnder && /^\+-/.test(words(rows[at.from] ?? []));
  const own = rows.slice(from, at.to).map((row) => words(faint ? row.filter(({ color }) => color !== faint) : row).replace(isPlain ? PLAIN_EDGES : EDGES, isPlain ? "$1$2" : "$1$2$3"));
  // the hint is no word of theirs: it has another colour than the blanks before it
  const first = rows[from] ?? [], hint = first.findIndex(({ char }, at) => at > 9 && char !== " ");
  return /^ {10,}\S/.test(own[0] ?? "") && (!first[hint]?.color || first[hint].color !== first[hint - 1]!.color) ? [] : own;
}
export function input(screen: Screen): "empty" | "draft" | null {
  const rows = rowsOn(screen);
  return rows && (rows.join("").trim() ? "draft" : "empty");
}
/** For a long paste the line has a sign alone, `📄 #1`: a card of that name over the status tells how long it is. */
export function typed(screen: Screen): string | null {
  const text = rowsOn(screen)?.join("\n").trim() ?? null, lines = linesOf(screen), card = lines.findLastIndex((line) => /^(?:╭─+|\+-+) (\S.* #\d+) (?:─+╮|-+\+)$/.exec(line)?.[1] === text);
  const size = card < 0 ? undefined : lines.slice(card).flatMap((line) => /^[╰+]-* (\+?\d+ (?:lines|chars)) /.exec(line)?.[1] ?? [])[0];
  return size ? `[paste ${size}]` : text;
}

/**
 * How full the conversation is, says its status in a word of its own: `▶──6%───╎──┃──131K─` with the marks of where it will be shortened,
 * `▶──131K─120%` once it is more than that, or `◫ 5.8%/131K` between two signs that part it. The name of the conversation may speak of the like.
 */
const FULL = [/(?:^| )[^ \p{L}\p{N}/~]+(?<used>[\d.]+)%[^ \p{L}\p{N}/]+(?<window>[\d.]+[KMB]?)[─-][^ \p{L}\p{N}/]*(?: |$)/u, /(?:^| )[^ \p{L}\p{N}/~]{3,}(?<window>[\d.]+[KMB]?)[─-](?<used>\d+)%[^ \p{L}\p{N}/]*(?: |$)/u, /(?:^|[^\p{L}\p{N}] )(?:◫|\ue70f|ctx:) (?<used>\d+\.\d)%\/(?<window>[\d.]+[KMB]?)(?=$| [^\p{L}\p{N}…])/u];
/** While somebody looks at a helper its own stands there, and a ghost in the place of the `π`. */
const HELPER = /^[^\p{L}\p{N}]*(?:👻|\u{f02a0}|@) /u;
export function runs(screen: Screen, recorded: Runs | null): Runs {
  // a long draft or a list to choose from may stand under the status, and over it a box whose title reads like a line to write on
  const all = linesOf(screen.trimEnd()).slice(-40), lines = all.slice(all.findLastIndex((line) => END.test(line)) + 1), at = lineOn(lines);
  const status = !at ? [] : [...at.top < at.from ? [lines[at.top]] : [], ...at.to < lines.length ? [lines.at(-1)] : []];
  // how often it was shortened already stands behind the window
  const words = status.map((line = "") => line.replace(/ ×\d+/, "")), found = words.some((line) => HELPER.test(line)) ? undefined : FULL.flatMap((full) => words.map((line) => full.exec(line)?.groups)).find(Boolean);
  return { ...recorded, context: fullOf(found?.["used"], found?.["window"]) };
}

/** Its head ends with its number. */
const HEAD = /█ +v\d+\.\d/;
/** What it says there itself before anybody has said anything, each once: a tip, the models to choose from, what is new in it, that there is a newer one, and that a new conversation has begun. */
const OWN = [/^ *Tip: .*(?:\n.+)*/m, /^ Model scope: .*(?:\n.+)*/m, /^─{8,}\n What's New\n[^]*?\n─{8,}$/m, /^─{8,}\n Update Available\n[^]*?\n─{8,}$/m, /^ \S+ New session started$/m];
/** A message has no sign of its own there, and so whatever else stands between the head and its line may be one. */
export function unsaid(terminal: string): string | null {
  const lines = linesOf(terminal.trimEnd()), at = lines.findLastIndex((line) => HEAD.test(line)), under = lines.slice(at + 1), line = lineOn(under);
  return at >= 0 && line && input(terminal) !== null && !OWN.reduce((rest, own) => rest.replace(own, ""), under.slice(0, line.top).join("\n")).trim() ? lines.slice(at).join("\n") : null;
}

/** How many messages wait. They stand under what they wait for, with their number, over the line that says how to edit them. */
export function queued(screen: Screen): number {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => /^\s*└ .+ to edit$/.test(line)), over = lines.slice(0, Math.max(end, 0));
  return over.slice(over.findLastIndex((line) => !line.trim()) + 1).reduce((all, line) => all + Number(/^ \S.* · (\d+)$/.exec(line)?.[1] ?? 0), 0);
}

/**
 * What it proposes to say next: alone in its line, right where words begin there, in the faint colour of the `π` the status starts
 * with, and never bold, as a model that somebody names is drawn. null where the edge cuts it.
 */
export function suggestion(screen: Screen): string | null {
  const rows = screen.trimEnd().split(/\r?\n/).slice(-12).map(cells), lines = rows.map((row) => row.map(({ char }) => char).join("").trimEnd()), at = lineOn(lines);
  const faint = rows.map((row) => row.find(({ char }) => !/[╭─ ]/.test(char))).findLast((cell) => cell?.char === "π")?.color;
  // what stands under it is the rest of a draft, or a list to choose from
  if (!faint || !at || input(screen) === null || lines.slice(at.from + 1, at.to).some(Boolean)) return null;
  const line = rows[at.from]!.slice(/^(?:╰─ |[❯▎▐] | )?/.exec(lines[at.from]!)![0].length);
  // it may draw its cursor itself, and a frame around all that
  if (line[0]?.inverse || (line[0]?.char === "▏" && line[0].color !== faint)) line.shift();
  const own = line.slice(0, line.findLastIndex(({ char }) => !/[ ─╯▌]/.test(char)) + 1), words = own.map(({ char }) => char).join("");
  return own.every(({ char, color, bold }) => char === " " || (color === faint && !bold)) && /^\S/.test(words) && /[\p{L}\p{N}]/u.test(words) && !/…$|^Queueing\b/.test(words) ? words : null;
}
