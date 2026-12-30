import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Claim, Records } from "../agent.ts";
import type { Json } from "../jsonl.ts";
import { type File, filesIn, geminiHomes, placesOf } from "./files.ts";
import { type Other, others, type Program, programOf } from "./program.ts";
import { follow, type Sent, tell } from "./session.ts";

/** The conversation that its command names. */
export const namedIn = (argv: readonly string[]): string | undefined => argv.flatMap((word, at) => /^(?:-r|--resume|--session-id)$/.test(word) ? [argv[at + 1] ?? ""] : /^--(?:resume|session-id)=(.*)$/.exec(word)?.[1] ?? []).find((id) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))?.slice(0, 8);
const goesBack = (argv: readonly string[]): boolean => argv.some((word) => /^(?:-r|--resume(?:=.*)?|--session-file(?:=.*)?)$/.test(word));


/** A time that `ps` tells has no parts of a second. */
export const SLACK_MS = process.platform === "linux" ? 100 : 1_000;
/** So long after it was started Gemini has a file for its conversation, and so long after `/clear`. */
const BEGINS_MS = 30_000, CLEARS_MS = 10_000;
/** So long a message takes from the list of what was typed into the conversation, where hooks and files are read on the way. */
const SENT_MS = 15_000;
/** The time of a file is that of the last tick, which is some ms behind the clock that a program reads. */
const TICK_MS = 50;

interface Typed { id: string; at: number; text: string }
const keyed = ({ id, at, text }: Typed): string => `${id} ${at} ${text}`;
/** All that people typed in a project, under the conversation that their Gemini began with, whichever it is in by now. `whole`: since when nothing is known to lack. */
interface List { all: readonly Typed[]; whole: number }
const MOST_TYPED = 20_000_000, MOST_LOST = 1_000, lists = new Map<string, List & { mark: string }>();
async function typedIn(place: string): Promise<List> {
  const path = join(place, "logs.json"), last = lists.get(path);
  const keep = (mark: string, all: readonly Typed[], whole: number): List => {
    if (lists.size > 100) lists.clear();
    lists.set(path, { mark, all, whole });
    return { all, whole };
  };
  // it is written anew each time, and may be half there
  for (let tries = 0; tries < 3; tries++) {
    if (tries > 0) await Bun.sleep(20);
    const now = await stat(path).catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : null);
    if (now === undefined) return !last ? { all: [], whole: 0 } : last.mark === "" ? last : keep("", [], Date.now());
    if (!now) break;
    const mark = `${now.ino}.${now.size}.${now.mtimeMs}`;
    if (last?.mark === mark) return last;
    if (now.size > MOST_TYPED) return keep(mark, [], Infinity);
    try {
      const all = (JSON.parse(await readFile(path, "utf8")) as Json[]).map((one) => ({ id: String(one["sessionId"]).slice(0, 8), at: Date.parse(one["timestamp"]), text: String(one["message"]).trim() }));
      const [first] = last?.all ?? [];
      if (!last || !first) return keep(mark, all, last ? Math.min(last.whole, Date.now()) : 0);
      // another list took its place, or two wrote it at once and one of them lost what the other had added
      const there = new Set(all.map(keyed)), lost = last.all.filter((one) => !there.has(keyed(one)));
      return lost.includes(first) || lost.length > MOST_LOST ? keep(mark, all, Date.now()) : keep(mark, lost.length > 0 ? [...lost, ...all].sort((a, b) => a.at - b.at) : all, last.whole);
    } catch { /* once more */ }
  }
  return { all: last?.all ?? [], whole: Infinity };
}

const says = ({ at, texts }: Sent, typed: Typed): boolean => typed.text !== "" && at >= typed.at - TICK_MS && at <= typed.at + SENT_MS && texts.some((text) => text.startsWith(typed.text));
const sentIn = async ({ path }: File): Promise<readonly Sent[]> => (await follow(path).catch(() => null))?.sent ?? [];
/** Under whose name this message was typed. Where the same was typed in two at about the same time nobody can tell. */
function nameOf(sent: Sent, all: readonly Typed[]): string | undefined {
  const [name, ...more] = new Set(all.flatMap((one) => says(sent, one) ? [one.id] : []));
  return more.length > 0 ? undefined : name;
}
/** By the first words in it: its own id where a program began with it, that of another one where a `/clear` there began it. */
async function begunBy(file: File, all: readonly Typed[]): Promise<string | undefined> {
  for (const [index, sent] of (await sentIn(file)).slice(0, 5).entries()) {
    const name = nameOf(sent, all);
    // it may have been gone back to since
    if (name) return index === 0 || name !== file.id ? name : undefined;
  }
  return undefined;
}

const CLEAR = /^\/(?:clear|new)(?:\s|$)/, ELSEWHERE = /^\/(?:resume|chat)(?:\s*$|\s+(?!(?:list|save|resume|load|delete|share|debug|checkpoints?)\b))/;
/** All that may have been begun by a `/clear`: a file that lost its first line tells the minute alone. */
const clearedAt = (files: readonly File[], at: number): File[] => files.filter(({ began, until, changed }) => until >= at && began <= at + CLEARS_MS && changed >= at - TICK_MS);

/** Whether a `/clear` may have begun this one, as long as nobody has said anything there that tells: not where each that may have has begun another one. */
async function isCleared(file: File, files: readonly File[], all: readonly Typed[]): Promise<boolean> {
  const clears = all.filter(({ id, at, text }) => id !== file.id && CLEAR.test(text) && clearedAt([file], at).length > 0), theirs = clears.length === 0 ? [] : await Promise.all(files.filter((other) => other !== file && clears.some(({ at }) => clearedAt([other], at).length > 0)).map((other) => begunBy(other, all)));
  return [...new Set(clears.map(({ id }) => id))].some((id) => clears.filter((one) => one.id === id).length > theirs.filter((name) => name === id).length);
}

/** By program, the conversation it began with, whose file may be gone until somebody says something, and when that was seen first and last. */
const firsts = new Map<string, { file: File; since: number; seen: number }>();
const keyOf = ({ pid, began }: Pick<Program, "pid" | "began">): string => `${pid}.${Math.round(began / 2_000)}`;
/** A time that was read twice may be rounded in two ways. */
const keysOf = ({ pid, began }: Pick<Program, "pid" | "began">): string[] => [0, 1_000, -1_000].map((ms) => keyOf({ pid, began: began + ms }));
const noted = (program: Pick<Program, "pid" | "began">): { file: File; since: number } | undefined => keysOf(program).map((key) => firsts.get(key)).find(Boolean);
function note(program: Program, file: File): File {
  const now = Date.now(), { since = now } = noted(program) ?? {};
  if (firsts.size > 500) firsts.clear();
  firsts.set(keyOf(program), { file, since, seen: now });
  return file;
}
const lives = (key: string): boolean => { try { return process.kill(Number(key.split(".")[0]), 0); } catch { return false; } };
/** Whether another one had it too while this program ran: what is typed there stands under the same name. */
const isShared = ({ id }: File, program: Program): boolean => [...firsts].some(([key, { file, seen }]) => file.id === id && !keysOf(program).includes(key) && (seen >= program.began || lives(key)));

/** By program, the others that began about when it did: nobody joins them later. */
const rivals = new Map<string, { until: number; all: Promise<Other[]> }>();
function rivalsOf(program: Program, folder: string): Promise<Other[]> {
  const key = keyOf(program), known = rivals.get(key), now = Date.now();
  if (known && now < known.until) return known.all;
  const all = others(program, folder).then((those) => those.filter(({ began }) => Math.abs(began - program.began) <= BEGINS_MS));
  if (rivals.size > 200) rivals.clear();
  rivals.set(key, { until: now - program.began > BEGINS_MS + 5_000 ? Infinity : now + 2_000, all });
  return all;
}

interface Found { sure: boolean; those: readonly File[] }
/** What may have been begun by a program that was started then. */
const mayBe = (among: readonly File[], { began }: { began: number }): File[] => among.filter((file) => file.until >= began - SLACK_MS && file.began <= began + BEGINS_MS);
/** Which conversation a program began with: several where nobody can tell which of these, none where it has none yet. */
async function firstOf(program: Program, files: readonly File[], all: readonly Typed[], folder: string): Promise<Found> {
  const known = noted(program), named = namedIn(program.argv), id = known?.file.id ?? named, last = files.filter((file) => file.id === id).sort((a, b) => b.began - a.began)[0];
  if (!known && !last && (named || goesBack(program.argv))) return { sure: false, those: [] };
  const near = named ? [] : (await rivalsOf(program, folder)).filter((one) => !noted(one)), taken = new Set([...firsts.values()].map(({ file }) => file.id));
  if (last ?? known) {
    // it goes on in another file of the same name where a hook has it begin anew
    const its = note(program, last ?? known!.file);
    if (named || !known) return { sure: true, those: [its] };
    // where another one that is gone by now had taken its file away, that comes back as soon as somebody says something here
    const others = mayBe(files, program).filter((file) => !taken.has(file.id) && file.began <= known.since && !near.some((one) => one.sure && mayBe([file], one).length > 0)), makers = await Promise.all(others.map((file) => begunBy(file, all)));
    const also = others.filter((file, index) => makers[index] === file.id);
    return { sure: also.length === 0, those: [its, ...also] };
  }
  const around = files.filter((file) => !taken.has(file.id) && [program, ...near].some((one) => mayBe([file], one).length > 0)), makers = new Map(await Promise.all(around.map(async (file) => [file, await begunBy(file, all)] as const)));
  const free = around.filter((file) => (makers.get(file) ?? file.id) === file.id), those = mayBe(free, program);
  if (those.length === 0) return { sure: false, those };
  const others = near.map((one) => ({ ...one, files: mayBe(free, one) }));
  // each has one of its own, so what is another one's alone is not this one's
  let left = those, more = others.flatMap(({ sure, files }) => sure ? [files] : []);
  for (let was = -1; was !== left.length + more.flat().length;) {
    was = left.length + more.flat().length;
    const alone = more.flatMap((files) => files.length === 1 ? files : []);
    left = left.filter((file) => !alone.includes(file));
    more = more.map((files) => files.length === 1 ? files : files.filter((file) => !alone.includes(file) && !(left.length === 1 && file === left[0])));
  }
  const [only] = left;
  const isDoubtful = !only || left.length > 1
    // one without a file, which may be gone or still come, may have made it if it was there by then
    || others.some(({ files, began }) => began - SLACK_MS <= only.until && (files.length === 0 || (files.length === 1 && files[0] === only)))
    || (makers.get(only) !== only.id && await isCleared(only, files, all));
  return isDoubtful ? { sure: false, those: left.length > 0 ? left : those } : { sure: true, those: [note(program, only)] };
}

/**
 * Where a program is by now that began with this one. What it goes to by `/clear` or `/resume` nothing names, and when a file
 * was begun proves nothing: another Gemini that starts in the same folder removes the one that was begun here, begins its own,
 * and may be gone before anybody looks. So only what was typed since then does, once it stands in one file, and in no other.
 */
async function goneTo(begun: File, files: readonly File[], all: readonly Typed[], program: Program): Promise<Found> {
  const since = program.began - SLACK_MS, its = all.filter(({ id, at }) => id === begun.id && at >= since), last = its.findLastIndex(({ text }) => CLEAR.test(text) || ELSEWHERE.test(text)), move = its[last];
  const words = its.slice(last + 1).filter(({ text }) => !text.startsWith("/")).slice(move ? -20 : -1), [first] = words;
  const held = first ? (await Promise.all(files.filter(({ changed }) => changed >= first.at - TICK_MS).map(async (file) => (await sentIn(file)).some((sent) => words.some((one) => says(sent, one)) && nameOf(sent, all)) ? [file] : []))).flat() : [];
  // what was typed in two at once may have been lost from the list, and a `/clear` with it
  if (!move) return held.length === 0 || held.some(({ id }) => id === begun.id) ? { sure: true, those: [begun] } : { sure: false, those: [begun, ...held] };
  const next = CLEAR.test(move.text) && !isShared(begun, program) ? clearedAt(files.filter(({ id }) => id !== begun.id), move.at) : null, [only] = held;
  if (only && held.length === 1 && (next ? next.includes(only) : !isShared(begun, program))) return { sure: true, those: held };
  return { sure: false, those: [...new Set(next ? [...next, ...held] : [begun, ...files.filter(({ changed }) => changed >= since)])] };
}

/**
 * Which conversation the program is in. Nothing says so by itself: Gemini holds no file open. But it begins one as it is started, whose file says
 * when, and notes all that is typed under the name of that one, for as long as it runs: `/clear`, after which it begins another, and
 * each message, which then stands in the one that it is in. Where that proves nothing, what may be is left to the screen.
 */
export const own: NonNullable<Records["own"]> = async (running, _records, fresh): Promise<Claim> => {
  const program = await programOf(running, fresh);
  if (!program) return undefined;
  const places = (await Promise.all((await geminiHomes(running)).slice(0, 1).map((home) => placesOf(home, running.folder)))).flat(), place = places[0];
  if (places.length !== 1 || !place) return undefined;
  const [files, { all, whole }] = await Promise.all([filesIn(place), typedIn(place)]), first = await firstOf(program, files, all, running.folder);
  const now = await Promise.all(first.those.map((one) => goneTo(one, files, all, program))), isSure = first.sure && whole <= program.began && now.every(({ sure }) => sure);
  const paths = [...new Set([...now.flatMap(({ those }) => those), ...whole > program.began ? files.filter(({ changed }) => changed >= program.began - SLACK_MS) : []].map(({ path }) => path))], [path] = paths;
  if (!path) return undefined;
  if (!isSure) return { among: paths };
  // it may be gone, as long as nobody has said anything there
  const { lines } = await follow(path).catch(() => ({ lines: [] }));
  return lines.some(({ value }) => tell(value).some(({ type }) => type === "user" || type === "text" || type === "call")) ? path : { begun: path };
};
