import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, type Cell, cells, joined, linesOf, paragraphs, SENDS, showsText, unwrapped } from "../screen.ts";
import { answersIn, type Box, boxOn, POINTER, type Row } from "./box.ts";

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
}

const POINTED = new RegExp(`^${POINTER} (.*)$`);
const OTHER = /^Other(?: \(type your own\)$|: ?(.*)$)/;
const options = (labels: readonly string[], details: readonly (string | null)[] = []): Asked["options"] =>
  labels.map((label, at) => ({ id: String(at + 1), label, detail: details[at] ?? null }));
const one = { many: false, write: false, ticks: [], own: null };

function dialogOn(screen: Screen): Dialog | null {
  const box = boxOn(linesOf(screen));
  if (!box) return null;
  if (box.title.startsWith("Allow tool: ")) return approval(box);
  if (box.title.startsWith("Custom answer: ")) return words(box);
  return /^Ask\b/.test(box.title) ? box.parts.length === 1 ? form(box) : ask(box) : null;
}

/** Whether a tool may run. */
function approval({ title, parts: [body = [], keys = []] }: Box): Dialog | null {
  // a tick box over the answers says whether an approved folder or file is for this session or for good: no answer itself
  const box = body.findLastIndex((line) => /^. \S+ Remember across sessions$/.test(line));
  const first = box < 0 ? body.findLastIndex((line) => /^. Approve$/.test(line)) : box + 1;
  // where only its own keys answer, nothing is said of Enter
  if (first < 0 || !/(?:⏎|Enter|\u{f0311}) select/u.test(joined(keys))) return null;
  const rows: { pointer: boolean; label: string }[] = [];
  for (const line of body.slice(first)) {
    if (/^. \S/.test(line)) rows.push({ pointer: POINTED.test(line), label: line.slice(2) });
    else if (rows.length > 0) rows.at(-1)!.label += ` ${line.trim()}`;
  }
  const before = body.slice(0, box < 0 ? first : box), about = before.map((line) => line.replace(/ ?[█│]$/, "")), cut = before.some((line) => /[█│…]$/.test(line));
  const dialog = pointed({
    text: title, about: about.join("\n").replace(/^Command: /, "").replace(/ ?…$/, "") || null, ...cut ? { cut } : {}, many: false, write: false, options: options(rows.map(({ label }) => label)),
  }, box < 0 ? rows : [{ pointer: POINTED.test(body[box]!), label: "" }, ...rows]);
  return dialog && { ...dialog, cursor: dialog.cursor - Number(box >= 0) };
}

/** The questions of omp 18: a page for each, the answers under a line, and a page with a button at the end. */
function ask({ parts: [heading = [], body = [], keys = []], columns }: Box): Dialog | null {
  // at the right edge it says that there is more of the question
  const words = heading.filter((line, at) => at > 0 || !line.startsWith(" ")), cut = words.some((line) => / {2,}…$/.test(line)), text = asProse(paragraphs(words), columns).replace(/ {2,}…/g, " …");
  if (!/(?:⏎|Enter|\u{f0311}) \w/u.test(joined(keys)) || !text) return null;
  const { head, rows, tail } = answersIn(body);
  if (text === "Review answers") {
    const button = body.findLastIndex((line) => POINTED.test(line));
    return button < 0 ? null : { ...one, cursor: 0, asked: { text, about: body.slice(0, button).join("\n").trim() || null, many: false, write: false, options: options(["Submit"]) } };
  }
  // its last answer opens a box to write in, so without it some are out of sight
  if (head.some(Boolean) || tail.some(Boolean) || !OTHER.test(rows.at(-1)?.label ?? "")) return null;
  const many = rows[0]!.many;
  const asked: Asked = { text, about: null, ...cut ? { cut } : {}, many, write: false, prose: true, options: options(rows.map(({ label }) => label), rows.map(({ more }) => more.length > 0 ? joined(more, columns - 4) : null)) };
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
    return { ...one, cursor: 0, keys: ["enter", "space"], asked: asked(label, { many: false, write: false, options: options([now, "Show all choices"]) }) };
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
  const { asked, ticks, cursor, own, kept, keys } = dialog, write = asked.options.length;
  const at = JSON.stringify([cursor, ticks, own]);
  const chosen = ids.map((id) => asked.options.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;
  const to = (row: number, key: string, last?: true): Press => row === cursor ? { at, key, ...last ? { last } : {} } : { at, key: row > cursor ? "down" : "up" };
  if (keys) return { at, key: keys[chosen[0]!]!, last: true };
  const other = asked.many ? ticks.findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  if (other >= 0) return to(other, "space");
  // on the row for own words Enter opens a line to write on
  if (asked.many && !text && OTHER.test(asked.options[cursor]?.label ?? "Other: ")) return { at, key: "up" };
  if (!text) return kept ? null : asked.many ? { at, key: "enter", last: true } : to(chosen[0]!, "enter", true);
  if (!own) return to(write, "enter");
  // a number or a name may stand there from the start
  return own.length === 0 ? { at, text } : showsText(own, text) ? { at, key: "enter", last: true } : own.length === 1 && write === 0 ? { at, key: "ctrl+u" } : null;
}

/**
 * omp's line to write on has six shapes, and a status over it or under it. A hint of omp's own is at the right, and what
 * it proposes to say next has the faint colour of the `π` the status starts with.
 */
export function input(screen: Screen): "empty" | "draft" | null {
  // a box that closes with a key has the keys
  const box = boxOn(linesOf(screen));
  if (box && (/^(?:Ask|Allow tool|Custom answer)\b/.test(box.title) || /⎋|\bEsc\b|\u{f12b7}/iu.test(box.parts.at(-1)!.at(-1) ?? ""))) return null;
  const tail = screen.trimEnd().split(/\r?\n/).slice(-12).map((row) => cells(row).filter(({ dim }) => !dim));
  const words = (row: readonly Cell[]) => row.map(({ char }) => char).join("").trimEnd();
  const lines = tail.map(words), bow = lines.findLastIndex((line) => /^╰─(?: |$)/.test(line)), status = tail.at(bow > 0 ? bow - 1 : -1)!;
  const faint = status.find(({ char }) => !/[╭─ ]/.test(char));
  const typed = (from: number, to = lines.length) => {
    const own = tail.slice(from, to).map((row) => words(faint?.char === "π" && faint.color ? row.filter(({ color }) => color !== faint.color) : row).replace(/^(?:╰─|[❯▎▐])|─╯$/g, ""));
    return own.join("").replace(/^ {10,}\S.*$/, "").trim() ? "draft" : "empty";
  };
  if (bow > 0) return lines[bow - 1]!.startsWith("│") ? "draft" : typed(bow);
  // the other shapes have the status under them
  if (!/ · .*\d%\/|◫/.test(lines.at(-1) ?? "")) return null;
  const above = lines.slice(0, -1), end = above.findLastIndex(Boolean);
  if (/^─{8,}$/.test(above[end] ?? "")) {
    const top = above.findLastIndex((line, at) => at < end && /^─{8,}$/.test(line));
    return top < 0 ? null : typed(top + 1, end);
  }
  const first = above.findLastIndex((line) => /^[❯▎▐]/.test(line));
  return first < 0 ? null : typed(first, lines.length - 1);
}

/** How many messages wait. They stand under what they wait for, with their number, over the line that says how to edit them. */
export function queued(screen: Screen): number {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => /^\s*└ .+ to edit$/.test(line)), over = lines.slice(0, Math.max(end, 0));
  return over.slice(over.findLastIndex((line) => !line.trim()) + 1).reduce((all, line) => all + Number(/^ \S.* · (\d+)$/.exec(line)?.[1] ?? 0), 0);
}
