import type { Runs } from "../../wire/v1.ts";
import type { Agent, Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, type Cell, cells, isNamed, joined, linesOf, paragraphs, placed, SENDS, showsText, UNREADABLE, unsaidUnder, unwrapped } from "../screen.ts";

/** The lowest rules of the screen, as wide as the pane: between them stands its line for messages, or a dialog in the place of that. The upper one may say a word. */
interface Frame { lines: string[]; raw: string[]; pane: number; top: number; end: number }
const RULE = /^─{8,}$/, UPPER = /^─{2,}(?: .+ ─+|─{6,})$/;
/** What goes on beside its answer has rows of its own there: with the pointer among them it says other keys, and takes them. */
const BESIDE = /^main(?: · ↓ to select)?$/;

function frameOn(screen: Screen): Frame | null {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => RULE.test(line)), top = lines.findLastIndex((line, at) => at < end && UPPER.test(line));
  const under = lines.slice(end + 1).filter(Boolean), foot = BESIDE.test(under[0] ?? "") ? under.slice(1).filter((line) => !/^[├└] /.test(line)) : under;
  // a list has its own keys there, and more than the one line that says what it runs
  return top < 0 || foot.length > 1 ? null : { lines, raw: screen.split(/\r?\n/), pane: Bun.stringWidth(lines[end]!), top, end };
}

/** The sign before its line, and the rows that somebody wrote there: under them may stand what `/` or `@` offers, the row at the pointer bold. */
function composerOn(screen: Screen): Frame & { sign: Cell; rows: string[]; away: boolean; chosen: string | undefined } | null {
  const frame = frameOn(screen);
  if (!frame || !/^[❯!](?: |$)/.test(frame.lines[frame.top + 1] ?? "") || / · read-only ─+$/.test(frame.lines[frame.top]!)) return null;
  const { lines, raw, top, end } = frame, rows = lines.slice(top + 1, end), [sign] = cells(raw[top + 1]!), [rule] = cells(raw[end]!);
  const isOffer = (row: string): boolean => /^ {2}(?:\S.*? {2,}\S.*|[↑↓] \d+ more)$/.test(row), isAt = (row: number): boolean => cells(raw[top + 1 + row]!).find(({ char }) => char.trim())?.bold === true;
  const offers = rows.findIndex((_, at) => at > 0 && rows.slice(at).every(isOffer) && rows.some((_, row) => row >= at && isAt(row)));
  const isGrey = ({ color }: Cell): boolean => color !== "" && color === rule?.color, typed = rows.slice(0, offers < 0 ? undefined : offers);
  // at rest it tells there of something that it can do, as grey as the rules. So is its sign while a question over it has the keys
  const isTip = typed.some((row) => row.slice(2).trim()) && typed.every((_, at) => cells(raw[top + 1 + at]!).slice(2).every((cell) => !cell.char.trim() || isGrey(cell)));
  return { ...frame, sign: sign!, rows: isTip ? [""] : typed.map((row) => row.slice(2)), away: isGrey(sign!), chosen: offers < 0 ? undefined : rows.find((_, at) => at >= offers && isAt(at)) };
}

/** null in a side chat too: what somebody has for the conversation is not for that. */
export function input(screen: Screen): "empty" | "draft" | null {
  const on = composerOn(screen);
  // without colours nobody can tell a tip of its own from words
  return !on || on.away || isBeside(screen) ? null : on.sign.char !== "!" && !on.rows.some((row) => row.trim()) ? "empty" : screen.includes("\x1b[") ? "draft" : null;
}

export function typed(screen: Screen): string | null {
  const on = composerOn(screen);
  return on && !on.away ? `${on.sign.char === "!" ? "!" : ""}${on.rows.join("\n").trim()}` : null;
}
/** `Agent.takes`. Nobody has recorded whether a paste opens that list, nor how it shows another name of one that it has. */
export function takes(screen: Screen, name: string, isWhole: boolean): number | null {
  const [, chosen] = /^ {2}\/(\S+)/.exec(composerOn(screen)?.chosen ?? "") ?? [];
  return isWhole || chosen === undefined ? null : Number(isNamed(chosen, name, false));
}
/** Null also for several lines: Ctrl+U takes out one, and stays at its beginning. */
export function written(screen: Screen): string | null {
  const on = composerOn(screen);
  return on && unwrapped(on.rows, on.pane - 2).length === 1 ? typed(screen) : null;
}

/** A person's words in the conversation have the sign of the line before them: with a dialog in the place of that nobody can tell. */
export const unsaid = (terminal: string): string | null => composerOn(terminal) && unsaidUnder(terminal, /^ {2}Muse Code \d\S*$/, /^(?:[❯!](?: |$)|◆ ! )/);

/** How many stand right over its line and wait: for the next step of its turn, or the end of it. */
export function queued(screen: Screen): number {
  const on = composerOn(screen), over = on?.lines.slice(0, on.top) ?? [], rows = over.slice(over.findLastIndex((line) => line.startsWith("◆ Queued input ")) + 1);
  return rows.length < over.length && rows.every((row) => /^(?:[├└] | {2})/.test(row)) ? rows.filter((row) => /^[├└] /.test(row)).length : 0;
}

/** `? 2 questions pending · ctrl+q to answer, or just reply`, right over its line. */
export function asides(screen: Screen): number | null {
  const on = composerOn(screen);
  return !on || on.away ? null : Number(/^\? (\d+) questions? pending\b/.exec(on.lines[on.top - 1] ?? "")?.[1] ?? 0);
}

/** A side chat has the pane to itself, and says so in the rule over its line. */
export const isBeside = (terminal: string): boolean => { const frame = frameOn(terminal); return frame?.lines[frame.top]!.startsWith("── Side Chat ─") === true; };

/** `◆ Thinking (1m 5s · esc to interrupt)`, cut where the pane ends. */
export const turn: NonNullable<Agent["turn"]> = (screen) => {
  const lines = linesOf(screen), [, hours = 0, minutes = 0, seconds] = lines.flatMap((line) => /^◆ .*\((?:(\d+)h )?(?:(\d+)m )?(\d+)s · esc\b/.exec(line) ?? []).slice(-4);
  return { seconds: seconds === undefined ? null : (Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds), stops: lines.filter((line) => /^(?:◆ Interrupted| {2}Model interrupted to submit steer instructions\.)$/.test(line)).length };
};

const EFFORT = "none|minimal|low|medium|high|xhigh|max|ultra";
/** The last line says the model by the name it has for people, and the effort, which stands in no record. What it wrote for whoever comes back stands right over its line for messages. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  const on = composerOn(screen), [, name, effort] = new RegExp(`^ {2}(\\S.*?) · (${EFFORT})(?= |$)`).exec(on?.lines.slice(on.end + 1).findLast(Boolean) ?? "") ?? [];
  const over = on?.lines.slice(0, on.top).join("\n").trimEnd() ?? "", [, first, more = ""] = /(?:^|\n)◆ Recap: (\S.*)((?:\n {9}\S.*)*)$/.exec(over) ?? [], recap = first === undefined ? null : joined([first, ...more.split("\n")]);
  if (!name) return { ...recorded, recap };
  // a narrow pane cuts the name
  const id = name.toLowerCase().replaceAll(" ", "-"), model = name.endsWith("…") ? recorded?.model : { id: recorded?.model?.id.toLowerCase() === id ? recorded.model.id : id, name };
  return { ...recorded, ...model && { model }, effort: effort!, recap };
}

/** A dialog that takes the row at its pointer with Enter, or a row by its number. */
interface List { asked: Asked; cursor: number; numbers?: true; /** It takes no key yet. */ soon?: boolean }
const options = (labels: readonly string[]): Asked["options"] => labels.map((label, at) => ({ id: String(at + 1), label, detail: null }));

/** What it asks before all else in a folder that is new to it: on a screen that has nothing but that. */
function trust(screen: Screen): List | null {
  const lines = linesOf(screen), pane = Math.max(...lines.map((line) => Bun.stringWidth(line))), parts = paragraphs(lines), keys = parts.at(-1) ?? [], ROW = /^([⟩ ]) (\d) {2}(\S.*)$/;
  if (parts[0]?.[0] !== "Do you trust this workspace?" || !/^Use Up\/Down or 1\/2, then Enter\. Esc quits\.$/.test(joined(keys))) return null;
  const [head, ...rest] = parts.slice(0, -1), from = rest.at(-1)?.findIndex((line) => ROW.test(line)) ?? -1, rows = rest.at(-1)?.slice(from).map((line) => ROW.exec(line)) ?? [];
  if (from < 0 || !rows.every((row, at) => row && Number(row[2]) === at + 1) || rows.filter((row) => row![1] === "⟩").length !== 1) return null;
  const about = [head!.slice(1), ...rest.slice(0, -1), rest.at(-1)!.slice(0, from)].filter((part) => part.length > 0).map((part) => joined(part, pane));
  return { asked: { text: head![0]!, about: about.join("\n\n"), many: false, write: false, options: options(rows.map((row) => row![3]!)) }, cursor: rows.findIndex((row) => row![1] === "⟩") };
}

/** Once, before the first message of all: which colours it is to have. */
function colours({ lines, top, end }: Frame): List | null {
  const [title, ...rows] = paragraphs(lines.slice(top + 1, end)).at(-2) ?? [], keys = joined(paragraphs(lines.slice(top + 1, end)).at(-1) ?? []), ROW = /^ {2}([⟩ ]) (\S.*)$/;
  if (keys !== "↑↓ choose · Enter save · Esc skip" || !title || rows.length < 2 || !rows.every((row) => ROW.test(row)) || rows.filter((row) => row.startsWith("  ⟩")).length !== 1) return null;
  return { asked: { text: title.trim(), about: null, many: false, write: false, options: options(rows.map((row) => ROW.exec(row)![2]!)) }, cursor: rows.findIndex((row) => row.startsWith("  ⟩")) };
}

const RUNS = "Would you like to run the following command?";
const ALLOWS = /^Would you like to (?:run the following command|allow this (?:network access|file access|tool action|memory write))\?$/;
/** Its title for the first 400 ms, in which it passes over every key. */
const SOON = "Approval request · keys active in a moment";
/** What that is called afterwards, by what stands under it. */
const CALLED = [[/^ {2}\$ /, RUNS], [/^ {2}(?:read|write) path:/, "Would you like to allow this file access?"], [/^ {2}tool action:/, "Would you like to allow this tool action?"]] as const;
const ENDS = ["Allow this stage once", "Abort the entire command", "Yes, proceed", "Yes, don't ask again this session", "Always allow this MCP tool", "No, and tell Muse Code what to do differently"];

/** Whether something may be done: in the place of its line, each answer behind the number that takes it at once. */
function approval({ lines, pane, top, end }: Frame): List | null {
  const body = lines.slice(top + 1, end).filter((line) => !line.startsWith("Change approval defaults in ")), ROW = /^[⟩ ] (\d)\. (\S.*)$/, from = body.findLastIndex((line) => /^[⟩ ] 1\. /.test(line));
  const [title = [], ...parts] = paragraphs(body.slice(0, Math.max(from, 0))), about = parts.flat(), soon = joined(title) === SOON, text = soon ? CALLED.find(([sign]) => sign.test(about[0] ?? ""))?.[1] : joined(title);
  // a row that has no room goes on at the edge, in the midst of a word; one that ends in its key is cut instead
  const rows = body.slice(from).filter(Boolean).reduce<string[]>((all, line) => ROW.test(line) || all.length === 0 ? [...all, line] : [...all.slice(0, -1), all.at(-1)! + line], []);
  if (from < 0 || !text || !ALLOWS.test(text) || about.length === 0 || rows.length < 2 || !rows.every((row, at) => Number(ROW.exec(row)?.[1]) === at + 1) || rows.filter((row) => row.startsWith("⟩")).length !== 1) return null;
  const answers = rows.map((row) => { const [, label, detail] = /^(.*?)(?: \((?:[a-z]|esc)\))?(?: {2}(.*))?$/.exec(ROW.exec(row)![2]!)!; return { full: Bun.stringWidth(row) === pane, label: label!, detail }; });
  // a command that it would allow from then on ends in dots of its own, and then only the key is cut
  const labels = answers.map(({ full, label, detail }) => !full || detail !== undefined ? label : / \.{3}(?: \([a-z]*)?$/.test(label) ? label.replace(/ \([a-z]*$/, "") : / \.\.?$/.test(label) ? label.replace(/\.+$/, "...") : ENDS.find((whole) => whole.startsWith(label.replace(/ \(?[a-z]*$/, (key) => key.startsWith(" (") ? "" : key))) ?? `${label}…`);
  const details = answers.map(({ full, detail }, at) => !detail ? null : !full ? detail : answers.find((other, row) => row !== at && !other.full && other.detail?.startsWith(detail))?.detail ?? `${detail}…`);
  const omits = about.some((line) => /^ {2}… \d+ command rows? omitted\b/.test(line)), cut = omits || [...labels, ...details].some((words) => words?.endsWith("…"));
  const asked = { text, ...cut ? { cut: true as const } : {}, many: false, write: false, options: labels.map((label, at) => ({ id: String(at + 1), label, detail: details[at]! })) };
  const on = { cursor: rows.findIndex((row) => row.startsWith("⟩")), numbers: true as const, soon };
  if (text !== RUNS) return { ...on, asked: { ...asked, about: unwrapped(about, pane - 2).join("\n") } };
  // each further line of a command has a bar, and what had no room of one stands deeper. Its parts that are allowed already are named before the one it asks about
  const staged = about.findIndex((line) => /^ {2}(?:Skipped )?Stage \d+\/\d+(?::|$)/.test(line)), told = about.slice(0, staged < 0 ? undefined : staged).filter((line) => !/^ +ctrl\+o view full command$/.test(line)), stage = staged < 0 ? [] : about.slice(about.findLastIndex((line) => /^ {2}Stage /.test(line)));
  // what stands behind the rows that it leaves out goes on with none that is there
  const command = told.reduce<string[][]>((all, line) => /^ {2}…/.test(line) ? [...all, [""]] : /^ {2}[$│]/.test(line) || all.length === 0 ? [...all, [line.slice(4)]] : [...all.slice(0, -1), [...all.at(-1)!, line.slice(4)]], []).map((line) => (/^ */.exec(line[0]!)![0]) + joined(line, pane - 4)).join("\n");
  const [, at, all] = /^ {2}Stage (\d+)\/(\d+)$/.exec(stage[0] ?? "")?.map(Number) ?? [], several = at !== undefined && all! > 1 && !cut;
  // the part it asks about now goes on right where its row was full, blanks and all
  const part = stage.slice(1).map((line, row, rows) => (row < rows.length - 1 ? line.padEnd(pane) : line).slice(row === 0 ? 2 : 16)).join("");
  return { ...on, asked: { ...asked, about: several ? `${command}\n\n${part}` : command, ...several && { command }, ...at !== undefined && placed(at, all!) } };
}

/** The tool it asks a person with, over its line, which is without the keys then. */
interface Form {
  asked: Asked;
  /** The pointer among the answers, the one for none of them, the row that hands ticks in, and the one that says something else instead. */
  cursor: number;
  /** For several: of each answer, and of none of them. */
  ticks: boolean[];
  /** Words beside an answer, that go with it. `open`: somebody writes them now. */
  note: { lines: string[]; open: boolean } | null;
  /** Words in the place of any answer. */
  instead: boolean;
  /** The look at all answers before they go. */
  sends?: true;
}
const NONE = "None of the above", INSTEAD = "Tell Muse what to do instead";
const FORM_KEYS = /^Enter to (?:select|toggle) · .*\bEsc to interrupt$/, REVIEW = /^Review answers before submit · .*\bEsc to go back$/;

function formOn(screen: Screen): Form | null {
  const on = composerOn(screen);
  if (!on?.away) return null;
  const over = on.lines.slice(0, on.top), head = over.findLastIndex((line) => /^\S/.test(line)), body = over.slice(head + 1, over.findLastIndex(Boolean) + 1), parts = paragraphs(body);
  if (head < 0) return null;
  const review = parts.at(-1)?.findIndex((line) => /^ {2}(?:⟩| ) \S/.test(line)) ?? -1;
  if (review > 0 && REVIEW.test(joined(parts.at(-1)!.slice(0, review)))) {
    const rows = parts.at(-1)!.slice(review), at = rows.findIndex((row) => row.startsWith("  ⟩")), send = rows.findIndex((row) => row.slice(4) === "Submit answers");
    return at < 0 || send < 0 ? null : { asked: { ...SENDS, about: unwrapped(rows.slice(0, send), on.pane - 5).join("\n") || null, options: options(["Submit answers"]), back: "esc" }, cursor: at - send, ticks: [], note: null, instead: false, sends: true };
  }
  const keysAt = body.findLastIndex((line) => /^ {2}Enter to (?:select|toggle) · /.test(line)), before = body.slice(0, Math.max(keysAt, 0));
  if (!FORM_KEYS.test(joined(body.slice(keysAt)))) return null;
  while (before.at(-1) === "") before.pop();
  const [, at, all] = /^ {2}(\d+) of (\d+)$/.exec(before.at(-1) ?? "")?.map(Number) ?? [];
  if (at !== undefined) before.pop();
  const first = before.findLastIndex((line) => /^ {2}[⟩ ] 1\. /.test(line)), ended = before.findIndex((line, row) => row > first && (!line || /^ {2}⚠ /.test(line))), stop = ended < 0 ? before.length : ended;
  // where it has no room it leaves the empty lines out, then the end of the question, and then lines of the answers, of which nothing tells
  if (first < 1 || before[first - 1] === "  …") return null;
  const rows: { lines: Cell[][] }[] = [], note: string[] = [], instead: string[] = [];
  let cursor = -1, into: "row" | "note" | "instead" = "row";
  for (let line = first; line < stop; line++) {
    const text = body[line]!, [, mark, number] = /^ {2}([⟩ ]) (\d)\. /.exec(text) ?? [], [, own] = /^ {6}Note \(optional\): ?(.*)$/.exec(text) ?? [], [, other] = /^ {4}Clarify: ?(.*)$/.exec(text) ?? [];
    if (number) {
      if (Number(number) !== rows.length + 1) return null;
      if (mark === "⟩") cursor = rows.length;
      into = "row"; rows.push({ lines: [] });
    } else if (own !== undefined) { into = "note"; note.push(own); continue; } else if (other !== undefined) { into = "instead"; instead.push(other); continue; }
    else if (into === "note") { note.push(text.trim()); continue; } else if (into === "instead") { instead.push(text.trim()); continue; }
    rows.at(-1)!.lines.push(cells(on.raw[head + 1 + line]!).slice(7));
  }
  // what the answer at the pointer would look like is drawn over them
  const box = before.findIndex((line) => /^ {2}┌─ Preview ─+┐$/.test(line));
  // the second column, or what stands under an answer in a narrow pane, is told apart by its colour alone
  const words = (part: readonly Cell[]): string => part.map(({ char }) => char).join(""), told = rows.at(-1)?.lines.flat() ?? [], grey = told.slice(INSTEAD.length).find(({ char }) => char.trim())?.color;
  if (cursor < 0 || !words(told).startsWith(INSTEAD) || !grey) return null;
  const answers = rows.map(({ lines }) => {
    const split = lines.map((line) => { const from = line.findIndex(({ char, color }) => char.trim() && color === grey); return from < 0 ? { label: words(line), detail: "", room: Infinity } : { label: words(line.slice(0, from)), detail: words(line.slice(from)).trim(), room: on.pane - 8 - from }; });
    // of a word that fills its row nobody can tell whether it goes on in the next one
    const told = split.filter(({ detail }) => detail), unsure = told.some(({ detail, room }, row) => row < told.length - 1 && !detail.includes(" ") && Bun.stringWidth(detail) >= room);
    return { label: joined(split.map(({ label }) => label)), detail: unsure ? null : joined(told.map(({ detail }) => detail)) || null };
  });
  const many = /^\[[ x]\] /.test(answers[0]!.label), handsIn = many ? answers.at(-2)! : null, own = answers.slice(0, many ? -2 : -1), none = own.at(-1)?.label.replace(/^\[[ x]\] /, "");
  if (own.length < 2 || none !== NONE || (handsIn && !/^Submit answer \(\d+ checked\)$/.test(handsIn.label)) || own.some(({ label }) => !label || /^\[[ x]\] /.test(label) !== many)) return null;
  const ticks = many ? own.map(({ label }) => label.startsWith("[x]")) : [], open = /▌$/.test(note.at(-1) ?? ""), written = note.length > 0 ? { open, lines: note.map((line) => line.replace(/▌$/, "").trim()).filter(Boolean) } : null;
  const text = asProse(paragraphs(body.slice(0, box < 0 ? first : box)), on.pane - 2);
  const given = { options: many ? ticks.slice(0, -1).flatMap((is, row) => is ? [String(row + 1)] : []) : cursor < own.length - 1 ? [String(cursor + 1)] : [], text: written && !open ? joined(written.lines) || null : null };
  const names = /^◆ Request user input (.+) — running/.exec(over[head]!)?.[1]?.split(", ") ?? [], topic = names.length === (all ?? 1) && !names.at(-1)!.endsWith("…") && !/^×\d/.test(names[0]!) ? names[(at ?? 1) - 1] : undefined;
  return {
    cursor, ticks, note: written, instead: instead.some((line) => line.replace("▌", "").trim()),
    asked: {
      text, about: null, ...topic && { topic }, ...at !== undefined && placed(at, all!), many, write: true, prose: true, ...at !== undefined && at > 1 && !open && cursor < rows.length - 1 ? { back: "left" } : {},
      ...given.text || (many && given.options.length > 0) ? { given } : {}, options: own.slice(0, -1).map(({ label, detail }, row) => ({ id: String(row + 1), label: label.replace(/^\[[ x]\] /, ""), detail })),
    },
  };
}

const listOn = (screen: Screen): List | null => { const frame = frameOn(screen); return trust(screen) ?? (frame && (approval(frame) ?? colours(frame))); };

/** Whether one waits there, by its keys, also where a low or narrow pane shows only a part of it, or it is of a kind that nobody has seen here. */
function waits(screen: Screen): boolean {
  const frame = frameOn(screen), over = composerOn(screen)?.away ? paragraphs(frame!.lines.slice(0, frame!.top)).at(-1) ?? [] : [], keys = over.findLastIndex((line) => /^ {2}(?:Enter to |Review answers )/.test(line));
  return (keys >= 0 && / · Esc to interrupt$/.test(joined(over.slice(keys)))) || frame?.lines.slice(frame.top + 1, frame.end).some((line) => /^(?:Change approval defaults in |\? Question \d+\/\d+$)/.test(line)) === true;
}

export const question = (screen: Screen): Asked | null | false => (listOn(screen) ?? formOn(screen))?.asked ?? (waits(screen) ? UNREADABLE : asides(screen) ? false : null);

/** Another number for each look at a question that takes no key yet. */
let looks = 0;

export function press(screen: Screen, choice: Choice): Press | null {
  const list = listOn(screen), form = list ? null : formOn(screen), chosen = choice.options.map((id) => (list ?? form)?.asked.options.findIndex((option) => option.id === id) ?? -1);
  if (chosen.includes(-1)) return null;
  if (form) return answer(form, chosen, choice);
  if (!list || chosen.length !== 1 || choice.text) return null;
  const [row] = chosen as [number], { cursor, numbers, soon } = list;
  // no two looks agree until it takes a key, so none goes in before
  if (numbers) return { at: soon ? `soon ${++looks}` : "", key: String(row + 1), last: true };
  return { at: String(cursor), ...cursor === row ? { key: "enter", last: true } : { key: row > cursor ? "down" : "up" } };
}

function answer({ asked, cursor, ticks, note, instead, sends }: Form, chosen: readonly number[], { text, over }: Choice): Press | null {
  const at = JSON.stringify([asked.place, cursor, ticks, note, instead]), none = asked.options.length;
  const to = (row: number, key: string, last?: true): Press => cursor === row ? { at, key, ...last && { last } } : { at, key: row > cursor ? "down" : "up" };
  if (sends) return text || chosen.length !== 1 ? null : to(0, "enter", true);
  // its line for them holds one line
  const words = text?.replace(/\s*\n\s*/g, " ").trim();
  if (instead || (asked.many ? chosen.length === 0 && !words : chosen.length !== (words ? 0 : 1))) return null;
  // own words go beside an answer, and without one beside the one for none of them: so the other questions keep theirs
  const beside = chosen[0] ?? none, other = ticks.findIndex((tick, row) => tick !== chosen.includes(row));
  if (note) {
    const same = words !== undefined && words !== "" && showsText(note.lines, words);
    if (same && other < 0) return to(beside, "enter", true);
    if (note.lines.length === 0 && note.open && words && other < 0 && cursor === beside) return { at, text: words };
    // Tab opens the line, and takes it away with its words. What somebody began there in the terminal stays theirs
    return same || note.lines.length === 0 || (over?.text && showsText(note.lines, over.text)) ? { at, key: "tab" } : null;
  }
  // with an open line Enter hands all in, so the ticks come first
  if (other >= 0) return to(other, "enter");
  return words ? to(beside, "tab") : asked.many ? to(none + 1, "enter", true) : to(beside, "enter", true);
}
