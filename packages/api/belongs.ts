import type { Asked } from "../agents/agent.ts";
import { legible } from "../agents/legible.ts";
import { literalIn } from "../agents/work.ts";
import type { Asks } from "../wire/asks.ts";

/** Of a line only its letters and digits: a terminal wraps, marks and colours it, and leaves out what Markdown says with signs, or draws `a^2` as `a²`. */
const bare = (line: string): string => line.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");

/** A link, or code, in which one is an example and stays as it is. */
const LINK = /`+[^`]*`+|\[((?:[^[\]]|\[[^[\]]*\])+)\]\(\s*(<[^<>]*>|(?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
/** A line as Codex draws it: of a link to a file only its words are there, and of one to a page not its title. One that is nothing but links is any file's name then, and stays. */
const drawn = (line: string): string => line.length > 5_000 || !bare(line.replace(LINK, (all, words?: string) => words === undefined ? all : "")) ? line : line.replace(LINK, (all, words: string | undefined, to: string) => words === undefined ? all : /^<?[a-z][a-z\d+.-]+:/i.test(to) ? `${words} ${to}` : words);

const times = (lines: readonly string[], line: string): number => lines.filter((other) => other === line).length;

/** So many of its newest lines a record is known by, and so many of the lowest lines on the screen decide between two. */
const NEWEST = 12, LOWEST = 3;
/**
 * A line this long is looked for across rows, by its beginning, as a terminal may cut the rest; a shorter one ("yes") only
 * as a row of its own.
 */
const LONG = 12, HEAD = 40;
/** A terminal with no more rows than these that have words is low: an answer, how long it took, and what stands around the line for messages. */
const LOW = 8;

/**
 * The terminal without the rows that show what was `typed`, as into the line for messages. That is no evidence, whoever typed it:
 * it is the lowest there is, and any conversation may have words that begin like it. Of a long one only the end may be in sight,
 * and before it may stand what an editor has selected.
 */
export function without(terminal: string, ...typed: readonly string[]): string {
  let rows = terminal.split("\n");
  for (const own of new Set(typed.map(bare))) {
    const all = rows.map(bare);
    let most = 0, begin = 0, end = 0;
    for (let to = rows.length; to > 0; to--) {
      let from = to, left = own;
      while (from > 0 && left.endsWith(all[from - 1]!)) left = left.slice(0, left.length - all[--from]!.length);
      if (from > 0 && left.length >= LONG && all[from - 1]!.endsWith(left)) [from, left] = [from - 1, ""];
      if (own.length - left.length > most) [most, begin, end] = [own.length - left.length, from, to];
    }
    if (most >= Math.min(own.length, LONG)) rows = rows.toSpliced(begin, end - begin);
  }
  return rows.join("\n");
}

interface Fits {
  at: number; ahead: boolean; thin: boolean;
  /** More than one record accounts for the screen. Ranking them cannot prove a change of conversation. */
  conflict?: true;
  /** The very lowest line that any of them has stands in this one alone: with a conflict, what tells it all the same where these are known to be all there are. */
  lowest?: true;
  /** With a conflict: all of it stands there from its first line on, as of a new conversation under the one before. Of one that is only quoted there is a part. */
  whole?: true;
}

/**
 * Which of these records a terminal shows, as `fits` says it. Where none does, the one that herdr names is looked at again,
 * unless another is known: with its links as they are drawn, and by its last line alone. A fork is never named, so neither
 * counts for a line that another record has too, or has with a link that goes elsewhere. What `fits` found is never put in doubt by either.
 */
export function belongs(...[terminal, records, known = -1, just = false, said = "", named = false]: Parameters<typeof fits>): Fits {
  const found = fits(terminal, records, known, just, said, named), [own, ...others] = records;
  if (found.at >= 0 || !named || known > 0 || !own) return found;
  const last = bare(own.at(-1) ?? ""), went = new Set(others.filter((lines) => lines.join("\n") !== own.join("\n")).flat().flatMap((line) => [bare(line), bare(drawn(line))]));
  const asDrawn = own.map((line) => went.has(bare(line)) || went.has(bare(drawn(line))) ? line : drawn(line));
  if (asDrawn.some((line, at) => line !== own[at]) && (known === 0 || asDrawn.length > 1)) {
    const again = fits(terminal, [asDrawn, ...others], known, just, said, named);
    if (again.at === 0) return again;
  }
  // a low terminal has room for nothing but a short last answer: in rows of its own, and below nothing that is not of this conversation
  const rows = terminal.split("\n").map(bare).filter(Boolean), end = bare(asDrawn.at(-1) ?? "");
  if (known !== 0 || rows.length > LOW || end.length < LONG || went.has(last) || went.has(end) || bare(said) === last) return found;
  const from = rows.findIndex((_, at) => rows.slice(at).some((_, more) => rows.slice(at, at + more + 1).join("") === end)), all = own.map(bare);
  return from >= 0 && rows.slice(0, from).every((row) => all.some((line) => line.includes(row))) ? { at: 0, ahead: false, thin: true } : found;
}

/**
 * Which of these records a terminal shows, by the lines each says it would show, oldest first; `at` -1 for none. The lowest
 * lines decide: those of a conversation that was left stand further up, and one line alone may be anybody's. Where lines
 * of two records begin alike, a place is only that one's which goes on there as the terminal does. `known` is the one
 * that agreed last, `just` when that was only a moment ago. `ahead`: it is `known`, though a fork of it has more of what is
 * there. `thin`: so little speaks for it that the program itself knows better, where it tells. `said` stands in the line for
 * messages and is no evidence: any conversation may have had the same words. `named`: herdr names the first of
 * them. That is no word against the known one, as Codex names another only once something is said in it, and a fork never.
 */
function fits(terminal: string, records: readonly (readonly string[])[], known = -1, just = false, said = "", named = false): Fits {
  const rows = terminal.split("\n").map(bare).filter(Boolean), text = rows.join("");
  let length = 0;
  const starts = rows.map((row) => (length += row.length) - row.length);
  /** The place where most of a line stands, the lowest of several, and how much; all of it counts for more than its length. */
  const place = (line: string): [at: number, much: number] => {
    if (line.length < LONG) return [starts[rows.lastIndexOf(line)] ?? -1, line.length + LONG];
    const head = line.slice(0, HEAD);
    let best = -1, most = 0;
    for (let at = text.lastIndexOf(head); at >= 0; at = at > 0 ? text.lastIndexOf(head, at - 1) : -1) {
      let much = head.length;
      while (much < line.length && text[at + much] === line[much]) much++;
      if (much === line.length) much += LONG;
      if (much > most) { best = at; most = much; }
    }
    return [best, most];
  };
  /**
   * That of a line which began above the terminal, whose first or second row then goes on in the middle of it: in the first
   * Codex keeps what was asked. How that row goes on and how the line ends are enough, as a link between may be drawn otherwise.
   */
  const rest = (line: string): [at: number, much: number] => {
    const end = line.length > HEAD ? text.lastIndexOf(line.slice(-HEAD)) : -1, at = starts.slice(0, 2).find((row) => row <= end && line.includes(text.slice(row, row + HEAD)));
    return at === undefined ? [-1, 0] : [at, end + HEAD - at];
  };
  const likely = known < 0 && named ? 0 : known;
  const top = new Map<number, number>(), unsent = said.split("\n").map(bare);
  const found = records.map((lines, index) => {
    const all = lines.map(bare).filter(Boolean).reverse(), newest = [...new Set(all)].slice(0, NEWEST).filter((line) => !unsent.includes(line)), stand = newest.map(place), places = new Map<number, number>();
    // other lines may end like it, so that counts only for the likely one, and only where all that came later is there
    const above = index === likely ? stand.findIndex(([at]) => at < 0) : -1;
    if (above >= 0) stand[above] = rest(newest[above]!);
    for (const [at, much] of stand) {
      if (at < 0) continue;
      places.set(at, Math.max(much, places.get(at) ?? 0));
      top.set(at, Math.max(much, top.get(at) ?? 0));
    }
    // on a small terminal only so many of them have room
    let room = text.length;
    const fit = Math.min(rows.length, newest.filter((line) => (room -= line.length) >= 0).length);
    // where the likely one ends in nothing but lines that are on the screen ("go on", "Done.", "go on", "Done."), each time
    // they stand there counts: they leave no room for the others
    const there = new Set([...unsent, ...newest.filter((_, at) => stand[at]![0] >= 0)]), end = index === likely ? all.slice(0, [...all, ""].findIndex((line) => !line || !there.has(line))) : [];
    const more = end.length === 0 ? 0 : newest.reduce((sum, line) => sum + Math.max(1, Math.min(times(end, line), line.length < LONG ? times(rows, line) : text.split(line).length - 1)) - 1, 0);
    return { all: newest.length, fit, more, places, ends: stand[0] !== undefined && stand[0][0] >= 0, last: newest[0]?.length ?? 0 };
  });
  const lowest = [...top.keys()].sort((a, b) => b - a).slice(0, LOWEST), alone = found.filter(({ places }) => places.has(lowest[0]!)).length === 1;
  /** Where the newest lines are the same, as of two agents that gave the same long answer: in how many places they stand with those before them. */
  const support = new Map<number, Set<number>>();
  const older = (index: number, least = 1): Set<number> => {
    const known = least === 1 ? support.get(index) : undefined;
    if (known) return known;
    const places = new Set([...new Set(records[index]!.map(bare))].flatMap((line) => line.length >= least && !unsent.includes(line) ? place(line)[0] : []).filter((at) => at >= 0));
    if (least === 1) support.set(index, places);
    return places;
  };
  const possible: number[] = [];
  let best = -1, most = [0, 0, 0, 0, 0], agrees = false;
  for (const [index, { all, fit, ends, last, places, more: again }] of found.entries()) {
    const more = places.has(lowest[0]!) ? again : 0;
    // a third of those that have room, or of all where that is one. Or the very last one with another, or alone where it is
    // a long one of the known record: a diagram is drawn as no record has it, and may push the rest away
    const some = places.size >= (index === known ? 1 : Math.min(all, 2));
    if (!(some && (places.size + more) * 3 >= (fit + more > 1 ? fit : all)) && !(ends && ((index === known && last >= HEAD) || places.size > 1 || older(index, LONG).size > (last < LONG ? 0 : 1)))) continue;
    const own = [...places].flatMap(([at, much]) => much === top.get(at) ? [at] : []);
    if (own.length === 0) continue;
    possible.push(index);
    if (index === known) agrees = true;
    // then whether all of it is there and it alone has the lowest, as a fork in which the last words were said again. Then how many
    // there are, then whether it ends there and is known and named, then how few are missing. Of two that say the same it is the
    // known one, then the likelier, which comes first
    const here = [lowest.filter((at) => own.includes(at)).length, Number(alone && places.size === all && own.includes(lowest[0]!)), own.length, Number(ends && named && index === 0 && index === known), own.length / all];
    const differs = here.findIndex((value, at) => value !== most[at]);
    if (differs < 0 ? older(index).size + (index === known ? 0.5 : 0) > older(best).size : here[differs]! > most[differs]!) { best = index; most = here; }
  }
  // A tool can print another conversation's paths or its entire brief below the
  // agent's own words. Only a strict subset of the winner's evidence is harmless
  // (e.g. the common end of two replies with different prompts above it).
  // Compare the full evidence here: a shorter fork can have older lines
  // among its newest twelve that the longer one has a few lines further up.
  if (possible.length > 1) for (const index of possible) {
    // Compare a clipped first line on equal terms. The hint that triggered
    // the original check of its tail cannot resolve identical records.
    const places = older(index);
    for (const line of records[index]!) {
      const text = bare(line);
      if (unsent.includes(text)) continue;
      const [at] = rest(text);
      if (at >= 0) places.add(at);
    }
  }
  const conflict = possible.length > 1 && possible.some((index) => {
    if (index === best) return false;
    const own = older(index), chosen = older(best);
    // one that began as the known one did, and of which nothing more is there, says nothing against that
    return (own.size >= chosen.size && best !== known) || [...own].some((at) => !chosen.has(at));
  });
  const told = (at: number, ahead = false): Fits => ({ at, ahead, thin: at >= 0 && found[at]!.places.size * 3 < found[at]!.all, ...conflict && { conflict: true, ...alone && at >= 0 && found[at]!.places.has(lowest[0]!) && { lowest: true, ...place(records[at]!.map(bare).find((line) => line && !unsent.includes(line)) ?? "")[0] >= 0 && { whole: true } } } });
  // what was said just now is on the screen before it is in the pane's own record. One that began as that did, a fork say,
  // may have the same words ("go on") and be ahead by them: the pane is in that one only if its newest line is there too
  if (best === known || !just || !agrees || found[best]!.ends) return told(best);
  const shown = [...found[best]!.places.keys()], shared = shown.filter((at) => found[known]!.places.has(at)).length;
  return shared * 2 >= shown.length ? { at: known, ahead: shared < shown.length, thin: true } : told(best);
}

/** Whether a line stands in this terminal, across rows as a long one is looked for above. */
export function standsIn(terminal: string): (line: string) => boolean {
  const rows = terminal.split("\n").map(bare), text = rows.join("");
  return (line) => { const own = bare(line); return own !== "" && (own.length < LONG ? rows.includes(own) : text.includes(own.slice(0, HEAD))); };
}

/** The rows of a dialog, by their letters and without the numbers of lines. The shortest ones stand everywhere. */
const rowsOf = (part: string): string[] => part.split("\n").map((line) => bare(line.replace(/^\s*\d+\s/, ""))).filter((line) => line.length > 3);
/** Whether `part`, a dialog's own shortened view with its headings and line numbers, is one of `whole`, of which a program leaves out what is a key to the terminal, or says which it is. */
export function holds(whole: string, part: string): boolean {
  const lines = rowsOf(part);
  return lines.length > 0 && [whole, Bun.stripANSI(whole), legible(whole)].map(bare).some((all) => lines.filter((line) => all.includes(line)).length >= lines.length * 0.8);
}

/** Whether a program may show it otherwise than it runs, as it has a sign that nobody sees; `isCode`: also one that is written as `\u001b` there. */
export const isOdd = (text: string, isCode = false): boolean => legible(text) !== text || (isCode && isOdd(literalIn(text)));

/** So many rows of a dialog may be none of the call that it asks for: `Environment: local`, or the lines of a file around the one that changes. Anybody can write the same into another call. */
const AROUND = 4;
/**
 * Which of `calls`, all that wait for an answer, a dialog asks for that shows `part`: the only one that it can be. It would have a row of any other one too, but where a sign stands in that which
 * nobody sees: there a program may have left out more.
 */
export function askedOf(calls: readonly string[], part: string): string | undefined {
  const rows = rowsOf(part), mayBe = (call: string): boolean => { const all = bare(call); return rows.length <= AROUND || isOdd(call) || rows.some((row) => all.includes(row)); };
  const [one, ...others] = new Set(calls.filter(mayBe));
  return one !== undefined && others.length === 0 && holds(one, part) ? one : undefined;
}

/** A key to the terminal that is whole. */
const ESC = "\x1b", BELL = "\x07", KEY = new RegExp(String.raw`${ESC}(?:\[[0-?]*[ -/]*[@-~]|[\]_X^][^${BELL}${ESC}]*(?:${BELL}|${ESC}\\)|P[^${ESC}]*${ESC}\\|[ -/]*[0-~])`, "g");
/** The lines of what a call was given, as omp draws them: as they are, since 19 without the keys to the terminal in them, before that of each only what follows its last carriage return, or all of it as JSON on one row. */
function drawnOf(given: Readonly<Record<string, unknown>>): string[][] {
  const lines: string[] = [], flat = JSON.stringify(given, (_, value: unknown) => { if (typeof value !== "string") return value; lines.push(...value.split(/\r?\n/)); return value.replace(/\s+/g, " "); });
  const all = [lines, lines.map((line) => line.replace(KEY, "")), lines.map((line) => Bun.stripANSI(line.slice(line.lastIndexOf("\r") + 1)))];
  // a line may begin as the program's own name of a detail does, which `part` is without, also behind a sign that no terminal draws
  return [...all, ...all.map((lines) => lines.map((line) => line.replace(/\p{Cc}/gu, "").replace(/^[A-Z][\w -]{0,30}: ?/, ""))), [flat], [Bun.stripANSI(flat)]].map((all) => all.map(bare));
}
/**
 * The same of a dialog that names its tool, `calls` being all of that one, and has nothing else in `part`: then the shortest row tells too. One row that is not cut has a whole line, or two where the first
 * ends in a colon.
 */
export function namedOf<Call extends { given: Readonly<Record<string, unknown>> }>(calls: readonly Call[], part: string, isCut: boolean): Call | undefined {
  // some tools say nothing of what they were given
  if (!part) return calls.length === 1 ? calls[0] : undefined;
  const rows = part.split("\n").map(bare).filter(Boolean), [row] = rows;
  const agrees = ({ given }: Call): boolean => row !== undefined && drawnOf(given).some((lines) => rows.length === 1 && !isCut ? lines.some((line, at) => line === row || line + (lines[at + 1] ?? "") === row) : rows.every((row) => lines.join("").includes(row)));
  const [one, ...others] = calls.filter((call) => isOdd(JSON.stringify(call.given), true) || agrees(call));
  return one && agrees(one) && others.every(({ given }) => JSON.stringify(given) === JSON.stringify(one.given)) ? one : undefined;
}

/** What a call does to one file, as far as its tool is known for that: a patch names each, and where it moves one to. Of one that is deleted there are no lines. */
function changesIn(name: string, { patchText, path, filePath = path, ...rest }: Readonly<Record<string, unknown>>): { files: string[]; lines: string[] }[] {
  if (!/^(?:edit|write|multiedit|(?:apply_)?patch)$/.test(name)) return [];
  if (typeof patchText !== "string") return typeof filePath === "string" ? [{ files: [filePath], lines: drawnOf(rest)[0]! }] : [];
  const all: { files: string[]; lines: string[] }[] = [];
  for (const line of patchText.split("\n")) {
    const [, does, file = ""] = /^\*\*\* ((?:Add|Update|Delete) File|Move to): (.+)$/.exec(line) ?? [];
    if (does === "Move to") all.at(-1)?.files.push(file); else if (does) all.push({ files: [file], lines: [] }); else if (!line.startsWith("*** ")) all.at(-1)?.lines.push(bare(line));
  }
  return all;
}
/**
 * Whether a call changes this file, whose change alone a dialog draws, and others too (`isMore`). It has a line of that change at least (`isThere`), however that is laid out: in two columns, or with
 * lines around it that no call has; where nothing of it is drawn the file alone tells. Two paths may be of one file however many of its folders each has.
 */
export function changeOf({ name, given }: { name: string; given: Readonly<Record<string, unknown>> }, file: string, drawn: string): { isMore: boolean; isThere: boolean } | undefined {
  const own = bare(file), all = changesIn(name, given), one = all.find(({ files }) => files.map(bare).some((other) => own.endsWith(other) || other.endsWith(own)));
  if (!one) return undefined;
  const rows = bare(drawn), lines = one.lines.filter(Boolean), long = lines.filter((line) => line.length > 3);
  return { isMore: all.length > 1 || one.files.length > 1, isThere: !rows || lines.length === 0 || (long.length > 0 ? long : lines).some((line) => rows.includes(line)) };
}

const FENCE = /^\s*(?:`{3,}|~{3,}).*$/gm, dotted = (text: string): string => text.split("…").map(bare).join("…");
/** What a terminal may draw of Markdown, by its letters: of a link its words alone, or where it leads too, and of a block of code its language, or not. */
const drawings = (text: string): string[] => [text, text.replace(FENCE, "")].flatMap((one) => [one.replace(LINK, (all, words?: string) => words ?? all), one.replace(LINK, (all, words: string | undefined, to: string) => words === undefined ? all : words === to ? to : `${words} ${to}`)]).map(dotted);
/** Whether `shown` may be what a terminal draws of `whole`: all of it, or where dots stand at an end what is before or behind these. Others are of whoever wrote it. */
function draws(shown: string, whole: string): boolean {
  const all = dotted(shown), above = all.startsWith("…"), below = all.endsWith("…"), part = all.slice(above ? 1 : 0, below ? -1 : undefined);
  return drawings(whole).some((one) => one === all || (above && below ? one.includes(part) : above ? one.endsWith(part) : below && one.startsWith(part)));
}

const PICK = " (Recommended)", /** The answer for other words that omp has behind those of the agent. */ OTHER = /^Other(?: \(|: )/;
/**
 * A question of which a dialog shows only a part, in the words of the call that `asks` it, and its answers whole. null where it
 * is not that one: something else is shown, or other answers are.
 */
export function wholeOf({ text, options }: Asked, { question, options: answers, recommended }: Asks): Pick<Asked, "text" | "options"> | null {
  const whole = answers.map(({ label, description, preview }) => ({ label, detail: [description.trim(), preview.replace(FENCE, "").trim()].filter(Boolean).join(" │ ") }));
  const isIt = draws(text, question) && options.length === whole.length + Number(OTHER.test(options[whole.length]?.label ?? ""))
    && whole.every(({ label, detail }, at) => { const shown = options[at]!; return [label, label + PICK].some((own) => draws(shown.label, own)) && draws(shown.detail ?? "", detail); });
  return !isIt ? null : { text: question, options: options.map((option, at) => {
    const { label, detail } = whole[at] ?? option;
    return { ...option, ...option.label.endsWith("…") && { label: at === recommended ? label + PICK : label }, ...option.detail?.endsWith("…") && { detail } };
  }) };
}
