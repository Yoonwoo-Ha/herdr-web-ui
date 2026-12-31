/** Records an agent keeps as a file of JSON values, one per line, only ever added to: the entries, read from its end. */
import { constants } from "node:fs";
import { type FileHandle, open, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { Entry, Goal, Runs, Step, Task } from "../wire/v1.ts";
import type { About, Picture, Records, Stretch } from "./agent.ts";
import { breathe } from "./breathe.ts";
import { typedByCore } from "./core-notes.ts";
import { isUndone, linesOf } from "./lines.ts";
import { isSaid, shownOf, summaryOf } from "./summary.ts";
import { beginsTurn, begunIn, Work } from "./work.ts";

export type Json = Record<string, any>;
type Without<Kind, Key extends string> = Kind extends unknown ? Omit<Kind, Key> : never;
type Tool = Extract<Entry, { type: "tool" }>;

/** How something that went on in the background ended. */
type Over = Exclude<Task["state"], "runs"> | undefined;

/** What one line of a record tells: an entry, a call of a tool, or the answer to an earlier call. */
export type Told =
  // `during`: it begins no turn, as one got it on its way or nothing is done for it. `call`: a call that is told as its words
  // `same`: the id of a note that several lines tell, each time the whole of it as known by then: it is one entry
  | Without<Exclude<Entry, Tool | { type: "files" }>, "id" | "pictures"> & { during?: true; call?: string; same?: string; pictures?: Picture[] }
  /**
   * `edits`: the files it changes if it goes well: the path of each, or `{ added: path }`, `{ deleted: path }` or
   * `{ changed: path }` where that is told, with what became of its lines as linesOf takes it. Only whole paths among
   * them count, as nobody knows the folder of the others. `apart`: nobody
   * waits for what it starts, as a server. `until`: that is over by then, also where nothing says so. `hands`: what the person
   * gets to read if it goes well. `stops`: what is over then, by each name that it may be told by. `late`: it was done
   * before that, as by a script that tells its steps once it is over, and so says nothing of what the agent does by now. `about`: what goes on
   * in the background that it asks after.
   */
  | { type: "call"; call: string; at: number | null; name: string; input: Json; purpose?: string | undefined; edits?: unknown[] | undefined; apart?: boolean | undefined; until?: number | undefined; hands?: string | undefined; stops?: readonly string[] | undefined; late?: boolean | undefined; about?: string | undefined }
  /**
   * `background`: it started this, which goes on until it is told as `ended`. `makes`: that is a new helper with a
   * conversation of its own, and not only one it wrote to. `edits`: what it says it changed, in place of
   * what was asked for; or only that this was a file that was not there before. `maybe`: its call is told only of some,
   * as the part of a script that is a patch: where there is none it answers nothing, and no page goes back for it.
   * `part`: more of it may come, each part by another name, as the same one may be told twice.
   * `ended`: how what its call is `about` has ended.
   */
  | { type: "answer"; call: string; /** When it came, where the clock is to go on from there: a person was asked. */ at?: number | null; ok: boolean | null; text: string; pictures?: Picture[]; background?: string | undefined; makes?: boolean; /** The agent stopped until others have something to say to it. */ waits?: true; edits?: unknown[] | "added" | undefined; maybe?: true; part?: string; ended?: Over }
  /** It started these too. `by`: only where this call is one of that name, as the same is told of others that start nothing. */
  | { type: "began"; at: number | null; tasks: ({ id: string; title: string } & Pick<Task, "kind" | "model">)[]; by?: { call: string; name: string } }
  | { type: "edited"; edits: unknown[] }
  /** Something of this call went wrong, or of the last one that is open, whatever its answer says of itself. */
  | { type: "failed"; what: string }
  /** The turn ends here. One that does not say so ends with the next message. */
  | { type: "over"; /** Where the last that was said in it tells only when that began. */ at?: number }
  /** Its model is asked something, which may stand nowhere else in what is told: where the turn was over one begins. */
  | { type: "asked" }
  /** The agent reports the foreground turn separately from its background jobs. `by`: the conversation that this is about. */
  | { type: "activity"; by?: string | undefined; working: boolean; at: number | null; count?: number; failed?: boolean; wake?: boolean; /** A lifecycle snapshot, or a reply that can end a turn only without such snapshots. */ source?: "lifecycle" | "waiting" | "reply" | "checkpoint" }
  /** That, or all of it, and how, where not well. `called`: by which alone it is known where it goes by another name there. */
  | { type: "ended"; background: string | null; called?: Pick<Task, "title" | "kind">; at?: number | null; how?: Over; /** Only a timer that rang: one that comes back goes on. */ rang?: true }
  /** All that goes on behind it, and what of it is over, as that stands then. What it does not name goes on no more, and nobody says how it ended. */
  | { type: "tasks"; at: number | null; tasks: Pick<Task, "id" | "title" | "state" | "began" | "ended" | "kind">[] }
  /** The conversation that the record is of and when it began, as its first line says. A copy of another one may stand behind that, with the times of then. */
  | { type: "own"; id: string; at: number | null }
  /** All that goes on behind the conversation `by`, in the lists `of` its program's own. What stood in one of these before and does not any more has ended, where that one names all, and nobody says how. */
  | { type: "listed"; by: string | undefined; at: number | null; lists: { of: string; kind: Task["kind"]; isWhole: boolean; tasks: Pick<Task, "id" | "title" | "began">[] }[] }
  /** All of its plan. */
  | { type: "plan"; at: number | null; steps: Pick<Step, "title" | "state">[] }
  /** What it goes on for by itself, or only how it stands with that; null where that was taken back. */
  | { type: "goal"; goal: Goal | Goal["state"] | null }
  /** What is new of one step; `state` null takes it out. */
  | { type: "step"; at: number | null; step: string; title?: string | undefined; state?: Step["state"] | null | undefined }
  /** It goes on by itself at this time. */
  | { type: "wakes"; at: number }
  /** It goes on by itself again and again, or once at some time, until it is told `off`. */
  | { type: "schedule"; id: string; at: number | null; off?: true }
  /** A person's words wait in its own queue, or are `out` of it again; null: something else, or it does not say what. */
  | { type: "queued"; at: number | null; text: string | null; out?: true }
  /** What it runs from here on. */
  | { type: "runs"; runs: Runs; /** A selection for the next request, even if a reply to an earlier one follows it. */ choice?: true };

/**
 * Where a line stands in its conversation, for programs that go back to an earlier message and on from there in the same
 * file; or that the message `without` is out from here on, with all that came after it. `command`: somebody ran it in the
 * agent's line, which may be the first thing after they went back, or stand beside a conversation that goes on without it.
 * `notes`: the id of a line that is no part of the talk. What follows it goes on from the line that it follows itself.
 */
export type Place = { id: string; parent: string | null; prompt: boolean; command?: boolean } | { without: string } | { notes: string; parent: string | null };

/** What a note is beside its words. */
export type NoteKind = Pick<Extract<Told, { type: "note" }>, "of" | "title" | "ended" | "failed" | "limit" | "tokens">;
/** How many tokens a conversation took before and after it was made shorter; a program that did not count writes a 0. */
export const shortenedBy = (before: unknown, after: unknown): Pick<NoteKind, "tokens"> =>
  typeof before === "number" && typeof after === "number" && before > 0 && after > 0 ? { tokens: { before, after } } : {};

/** The kinds of picture that every browser draws and that are nothing else. */
const DRAWN = /^image\/(?:png|jpeg|gif|webp)$/;
/** The pictures among the parts of a message or of what a tool answered, in the ways the programs write them. */
export function picturesOf(content: unknown): { pictures?: Picture[] } {
  const pictures = (Array.isArray(content) ? content as Json[] : []).flatMap((part): Picture[] => {
    const { type, data } = part?.["source"] ?? part ?? {}, url: unknown = part?.["image_url"], kind = part?.["source"]?.media_type ?? part?.["mimeType"];
    if (type !== "base64" && part?.["type"] !== "image" && part?.["type"] !== "input_image") return [];
    if (typeof url === "string") { const [head, of] = /^data:([\w/+.-]+);base64,/.exec(url.slice(0, 100)) ?? []; return head && DRAWN.test(of!) ? [{ type: of!, data: url.slice(head.length) }] : []; }
    return typeof data === "string" && DRAWN.test(kind) ? [{ type: kind, data }] : [];
  });
  return pictures.length > 0 ? { pictures } : {};
}

/** A picture that is told without its kind, by how its bytes begin; none where that is no picture a browser draws. */
const BEGINS = { iVBORw0KGgo: "image/png", "/9j/": "image/jpeg", R0lGOD: "image/gif", UklGR: "image/webp" };
export const pictureOf = (data: unknown): { pictures?: Picture[] } => { const [, type] = typeof data === "string" ? Object.entries(BEGINS).find(([head]) => data.startsWith(head)) ?? [] : []; return type ? { pictures: [{ type, data: data as string }] } : {}; };

/** How a task in the background ended, where that was not well. */
export const endedOf = (status: unknown): Pick<NoteKind, "ended"> =>
  status === "completed" ? {} : { ended: status === "failed" || status === "error" ? "failed" : "cancelled" };

const STEP: Readonly<Record<string, Step["state"] | null>> = { pending: "open", blocked: "open", in_progress: "now", completed: "done", done: "done", deleted: null, dropped: null, abandoned: null, cancelled: null, skipped: null, failed: null };
/** How a step stands, by the programs' own words: null where it is out of the plan. */
export const stepIs = (status: unknown): Step["state"] | null | undefined => STEP[String(status)];
/** A goal as Codex and OmO tell it; null where there is none any more. */
export function goalIn(goal: Json | null): Told[] {
  const { objective, status }: Json = goal ?? {};
  if (goal === null) return [{ type: "goal", goal: null }];
  const state = status === "complete" ? "done" : /_limited$/.test(status) ? "limited" : status === "active" || status === "paused" || status === "blocked" ? status : "unknown";
  return typeof objective === "string" && objective.trim() ? [{ type: "goal", goal: { text: objective.trim(), state } }] : [];
}
/** All of a plan, as each program names the title of a step. */
export const planOf = (at: number | null, steps: unknown, title: string): Told[] => Array.isArray(steps) ? [{ type: "plan", at, steps: (steps as Json[]).flatMap((step) => {
  const state = stepIs(step?.["status"]) === undefined ? "open" : stepIs(step["status"]), words = step?.[title];
  return state && typeof words === "string" && words.trim() ? [{ title: words.trim(), state }] : [];
}) }] : [];

export interface Line { at: number; end: number; value: Json }

/** By so many of its last lines that a screen shows too a record is known as a pane's. */
export const KNOWN = 50;
/** A page is made of whole windows of the file, the first of this size, until it has so many entries. */
const WINDOW = 256 * 1024;
/** By so many bytes of each of its ends a stretch of a record is known again. */
const SAMPLE = WINDOW / 4;
/** So much is read at once at most, where more is to be looked through. */
const WIDE = 16 * WINDOW;
/** So far back at most the beginning of a turn is looked for: pictures make few lines of many bytes. */
const LONG = 64 * WINDOW;
export const PAGE = 40;
/** What was read of a file counts again by its times only where it was looked at so long after it last changed: two changes close together may have the same ones. */
const SETTLED_MS = 2_000;

/** The bytes of a file between two places. */
const bytesIn = async (file: FileHandle, from: number, to: number): Promise<Buffer> => (await file.read(Buffer.alloc(to - from), 0, to - from, from)).buffer;
/** The whole lines among these bytes, which stand at `start` in their file, from the one that begins at `at` of them. The last line may still be being written: it is no line yet. */
async function linesAmong(bytes: Buffer, start: number, at: number): Promise<Line[]> {
  const lines: Line[] = [];
  for (let end; (end = bytes.indexOf(10, at)) >= 0; at = end + 1) {
    const turn = breathe();
    if (turn) await turn;
    let value: unknown;
    try { value = JSON.parse(bytes.toString("utf8", at, end)); } catch { /* a line cut by a crash */ }
    if (value && typeof value === "object") lines.push({ at: start + at, end: start + end + 1, value });
  }
  return lines;
}
/** The bytes between two places, and the whole lines that begin there. */
async function partOf(file: FileHandle, from: number, to: number): Promise<{ bytes: Buffer; lines: Line[] }> {
  const start = Math.max(0, from - 1), bytes = await bytesIn(file, start, to), at = from === 0 ? 0 : bytes.indexOf(10) + 1;
  return { bytes: bytes.subarray(from - start), lines: from > 0 && at === 0 ? [] : await linesAmong(bytes, start, at) };
}
const linesIn = async (file: FileHandle, from: number, to: number): Promise<Line[]> => (await partOf(file, from, to)).lines;

/** So much before a stretch of a record is looked at for what its first line goes on with. */
const BEFORE = WINDOW / 4;
type Take = (file: FileHandle, lines: readonly Line[]) => Promise<Line[]>;
/** The lines at the end of a record that begin at the byte `from` or later, each as it was `taken`, and by what all bytes from there to their `end` are known again. `wide`: as far back as somebody asked for since older ones were let go, and `was`: before that. */
interface Near { taken: Take; from: number; end: number; lines: Line[]; print: bigint; was: number; wide: number }
/** By record, what was read of its end: whoever asks meanwhile waits. `bytes`: how much of the record that is, once it is read. */
const nears = new Map<string, { near: Promise<Near>; bytes: number }>();
/** So much of all records together is kept, and each counts for so much at least. */
const KEPT = LONG, LEAST = 16 * 1024;
const printOf = (bytes: Buffer): bigint => BigInt(Bun.hash.xxHash3(bytes));
/**
 * The same lines and what came after them; null where they do not reach back far enough, or stand in the file no more. Every
 * byte of them is looked at for that: somebody may have taken a word out in their midst, and no time of a file tells that from
 * a line that was added. It is parsing them that takes long.
 */
async function further(known: Near, file: FileHandle, from: number, size: number): Promise<Near | null> {
  if (known.lines.length === 0 || known.end > size || known.from > from || size - known.from >= KEPT) return null;
  const bytes = await bytesIn(file, known.from, size), old = known.end - known.from;
  if (printOf(bytes.subarray(0, old)) !== known.print) return null;
  const more = await known.taken(file, await linesAmong(bytes, known.from, old)), lines = more.length > 0 ? [...known.lines, ...more] : known.lines, end = lines.at(-1)!.end;
  const wide = Math.max(known.wide, size - from), most = Math.max(known.was, wide), isLong = size - known.from > 2 * most, begin = isLong ? size - most : known.from;
  const print = isLong || more.length > 0 ? printOf(bytes.subarray(begin - known.from, end - known.from)) : known.print;
  return { ...known, from: begin, end, print, ...isLong ? { lines: lines.filter(({ at }) => at >= begin), was: wide, wide: 0 } : { lines, wide } };
}
/**
 * The lines from a byte to the end of a record, and those before that are kept. Several look there each second, for the list,
 * the alerts and every page, so what they tell is kept, and only what the record got since is parsed. A read of as much
 * as is kept of all, or more, stands by itself: nobody who wants the last lines is to wait for it, nor to look at all of it again.
 */
async function newest(record: string, file: FileHandle, from: number, size: number, taken: Take): Promise<Pick<Near, "from" | "lines" | "wide">> {
  if (size - from >= KEPT) return { from, lines: await taken(file, await linesIn(file, from, size)), wide: 0 };
  const before = nears.get(record)?.near, own = { bytes: LEAST, near: (async (): Promise<Near> => {
    const known = await before?.catch(() => undefined), now = known?.taken === taken ? await further(known, file, from, size) : null;
    if (now) return now;
    const { bytes, lines } = await partOf(file, from, size), end = lines.at(-1)?.end ?? from;
    return { taken, from, end, lines: await taken(file, lines), print: printOf(bytes.subarray(0, end - from)), was: 0, wide: size - from };
  })() };
  // the one asked for last stands last
  nears.delete(record);
  nears.set(record, own);
  const near = await own.near;
  own.bytes = Math.max(LEAST, near.end - near.from);
  let all = 0;
  for (const [other, { bytes }] of [...nears].reverse()) if (all + bytes > KEPT) nears.delete(other); else all += bytes;
  return near;
}

/**
 * The lines of the conversation as it stands: where somebody went back to an earlier message, those after it are out.
 * null where a line from `since` on went back to one that is not among these from `since` on, or shows that nobody had.
 */
function standing(lines: readonly Line[], place: (line: Json) => Place | null, since: number): Line[] | null {
  interface Step { line: Line; before: Step | null }
  const steps = new Map<string, Step>();
  let step: Step | null = null, last: string | undefined;
  /** By a note, the line of the talk that it follows. */
  const notes = new Map<string, string | null>();
  /** A command that hangs from an earlier line, by its number, with all that hangs from it, and where the conversation stood before it. */
  let aside: { from: number; ids: Set<string>; step: Step | null; last: string } | null = null;
  for (const [n, line] of lines.entries()) {
    const at = place(line.value);
    if (at && "notes" in at) {
      notes.set(at.notes, at.parent !== null && notes.has(at.parent) ? notes.get(at.parent)! : at.parent);
      step = { line, before: step };
      continue;
    }
    const here = at && "parent" in at && at.parent !== null && notes.has(at.parent) ? { ...at, parent: notes.get(at.parent)! } : at;
    if (here && "without" in here) {
      const first = steps.get(here.without);
      if (line.at >= since && !(first?.before && first.line.at >= since)) return null;
      if (first) step = first.before;
      last = undefined;
      continue;
    }
    if (here && aside) {
      if (here.parent !== null && aside.ids.has(here.parent)) { if (here.prompt) aside = null; else aside.ids.add(here.id); } else {
        // the conversation goes on from where it stood before that: nobody had gone back
        if (line.at >= since && lines[aside.from]!.at < since) return null;
        ({ step, last } = aside);
        for (const one of lines.slice(aside.from, n)) step = { line: one, before: step };
        aside = null;
      }
    }
    if ((here?.prompt || here?.command) && last !== undefined && here.parent !== last) {
      const back: Step | null | undefined = here.parent === null ? null : steps.get(here.parent);
      if (line.at >= since && !(back && back.line.at >= since)) return null;
      if (back !== undefined) {
        if (!here.prompt) aside = { from: n, ids: new Set([here.id]), step, last };
        step = back;
      }
    }
    step = { line, before: step };
    // a message of several lines begins with its first
    if (!here || here.id === last) continue;
    last = here.id;
    steps.set(last, step);
  }
  const kept: Line[] = [];
  for (; step; step = step.before) kept.push(step.line);
  return kept.reverse();
}

/** Where the lines begin whose answers all have their calls among them, so that no page parts the two. */
export function closed(lines: readonly Line[], tell: (line: Json) => Told[]): number {
  const told = lines.map(({ value }) => tell(value));
  let start = 0;
  for (;;) {
    const calls = new Set(told.slice(start).flat().flatMap((item) => item.type !== "answer" && "call" in item ? [item.call] : []));
    const loose = told.findLastIndex((items, at) => at >= start && items.some((item) => item.type === "answer" && !item.maybe && !calls.has(item.call)));
    if (loose < 0) return start;
    start = loose + 1;
  }
}

/** A file of a patch, as `edits` has it, with what is told of its `lines`. One that moved is gone from where it was. */
export const patched = (what: unknown, path: unknown, moved?: unknown, lines?: { patch?: unknown; all?: unknown }): unknown[] =>
  /^(?:add|added|create)$/.test(String(what)) ? [{ added: path, ...lines }] : /^deleted?$/.test(String(what)) ? [{ deleted: path, ...lines }] : moved && moved !== path ? [{ deleted: path }, { added: moved }] : [{ changed: path, ...lines }];

/** A command that opens a pull request, and not one that only looks for such words. */
const OPENS = /(?:^!?|[\n;&|(])[ \t]*(?:\w+=\S*[ \t]+)*gh(?:[ \t]+(?:-R|--repo)[ \t=]\S+)?[ \t]+pr[ \t]+create\b/;
/** What stands in quotes is no command: `rg 'a|gh pr create'`. */
const isOpening = (line: string): boolean => OPENS.test(line.replace(/'[^'\n]*'|"(?:\\.|[^"\\\n])*"/g, "''"));
const opens = ({ command }: Json): boolean => { const line: unknown = Array.isArray(command) ? command.at(-1) : command; return typeof line === "string" && isOpening(line); };

/** The files a turn changes, taken together over what its lines tell one after the other. */
class Edits {
  /** By path, whether there was such a file before the turn, whether there is one now, and its edits. */
  #files = new Map<string, { was: boolean; is: boolean; edits: Json[] }>();
  #calls = new Map<string, unknown[]>();
  /** `whole`: it is told the turn from its beginning on. Else nobody knows how its files were before. */
  constructor(private whole: boolean) {}

  /** Where a turn ends, what it changed; null before that, and where it changed nothing. */
  take(item: Told): Pick<Extract<Entry, { type: "files" }>, "changed" | "added" | "deleted" | "lines"> | null {
    if (item.type === "call" && item.edits) this.#calls.set(item.call, item.edits);
    const asked = item.type === "answer" && this.#calls.get(item.call) || [];
    const edits = item.type === "edited" ? item.edits : item.type !== "answer" || item.ok === false ? [] : item.edits === "added" ? asked.map((added) => ({ added })) : item.edits ?? asked;
    // a program may give the same id to a later call
    if (item.type === "answer") this.#calls.delete(item.call);
    for (const edit of edits as (Json | string | undefined)[]) {
      const { added, deleted, changed }: Json = Object(edit), path: unknown = added ?? deleted ?? changed ?? edit, last = this.#files.get(path as string);
      if (typeof path === "string" && isAbsolute(path)) this.#files.set(path, { was: last?.was ?? !added, is: !deleted, edits: [...last?.edits ?? [], Object(edit)] });
    }
    if (!isEnd(item)) return null;
    const files = [...this.#files].filter(([, { was, is }]) => was || is).map(([path, file]) => ({ path, ...file, lines: this.whole ? linesOf(file.edits) : null })).filter(({ was, is, edits, lines }) => !(this.whole && was && is && isUndone(edits, lines)));
    const added = files.filter(({ was }) => !was).map(({ path }) => path), deleted = files.filter(({ is }) => !is).map(({ path }) => path), lines = files.map(({ lines }) => lines);
    this.whole = true;
    this.#files.clear();
    this.#calls.clear();
    return files.length > 0 ? { changed: files.map(({ path }) => path), ...added.length > 0 && { added }, ...deleted.length > 0 && { deleted }, ...lines.some(Boolean) && { lines } } : null;
  }
}
const isEnd = (item: Told): boolean => item.type === "over" || beginsTurn(item);
/** Whether a turn ends in these lines: only then does it matter what the ones before tell of it. */
const endsIn = (lines: readonly Line[], tell: (line: Json) => Told[]): boolean => lines.some(({ value }) => tell(value).some(isEnd));

/** What the lines before some others tell of the turn that ends in those. `whole`: from its beginning on, and not only from as far back as was looked for that. */
interface Earlier { told: readonly Told[]; whole: boolean }
const NOTHING: Earlier = { told: [], whole: true };

/** Each kind of word on what an agent runs that a record has: a `recap` in it is an entry, and else only the screen has one. */
const KINDS: { readonly [Kind in Exclude<keyof Runs, "recap">]-?: true } = { model: true, effort: true, context: true, plans: true, over: true };
/**
 * What lines of a record say that its newest page tells too, or that it is known by: the latest word of each kind on what the agent
 * runs, the last of their lines that a screen shows, each with where its line stands, and when a person wrote last, undefined
 * where nobody did. `marks`: where the line stands that each of these words is taken from.
 */
interface Said { runs: Runs | undefined; shown: { at: number; text: string }[]; wrote: number | null | undefined; marks: ReadonlyMap<string, readonly [at: number, end: number]> }
const UNSAID: Said = { runs: undefined, shown: [], wrote: undefined, marks: new Map() };
/**
 * What all lines of a record say from the byte `back` up to `till`, the end of its last whole line, as it was found: in which file,
 * and how long that was. `print`: of the bytes at the lines its words are taken from, and of the last ones before `till`.
 */
interface Sum extends Said { file: string; size: number; back: number; till: number; print: bigint }
/** Of so many records that is kept: a pane has dozens that may be its own. */
const SUMMED = 1_000;

/** What the rows before these tell of the turn that ends in them, for an agent with a database. */
export function rowsBefore(lines: readonly Line[], tell: (line: Json) => Told[], rows: (from: number, to: number, most: number) => Line[], { files }: { files?: boolean }): Earlier | null {
  if (!files) return null;
  if (!endsIn(lines, tell)) return NOTHING;
  for (let most = 20; ; most *= 5) {
    const before = rows(0, lines[0]!.at, most), told = before.flatMap(({ value }) => tell(value)), whole = before.length < most || told.some(isEnd);
    if (whole || most > 10_000) return { told, whole };
  }
}

/**
 * The entries these lines tell. `earlier`: what the lines before them tell of the turn that they go on with; null where
 * nobody asks for the files.
 */
export function stretch(lines: readonly Line[], tell: (line: Json) => Told[], before: string | null, end: number, earlier: Earlier | null): Stretch {
  const entries: Entry[] = [], shown: string[] = [], opened: NonNullable<Stretch["opened"]> = [];
  const open = new Map<string, { entry: Tool; line: number; opens: boolean; hands: string | undefined; failed?: true }>();
  let ran: { at: number } | null = null, runs: Runs | undefined;
  const waits: string[] = [], leaves = (text: string): void => { const at = waits.indexOf(text); if (at >= 0) waits.splice(at, 1); };
  const edits = new Edits(earlier?.whole ?? false);
  for (const item of earlier?.told ?? []) edits.take(item);
  for (const line of lines) {
    // only by the line itself: whoever reads on from here has none of the entries before it
    let words: Extract<Entry, { type: "text" }> | null = null;
    for (const [index, item] of tell(line.value).entries()) {
      const id = `${line.at}.${index}`, changed = edits.take(item);
      if (earlier && changed) entries.push({ type: "files", id: `${line.at}.${index}f`, at: entries.at(-1)?.at ?? null, ...changed });
      if (item.type === "over" && words) words.ends = true;
      if (item.type === "queued" && item.text) if (item.out) leaves(item.text); else waits.push(item.text);
      if (item.type === "failed") { const asked = open.get(item.what) ?? [...open.values()].at(-1); if (asked) asked.failed = true; continue; }
      if (item.type === "activity" || item.type === "over" || item.type === "asked" || item.type === "edited" || item.type === "ended" || item.type === "wakes" || item.type === "schedule" || item.type === "queued" || item.type === "began" || item.type === "tasks" || item.type === "own" || item.type === "listed" || item.type === "plan" || item.type === "step" || item.type === "goal") continue;
      // its place is there before its words are
      if (item.type === "text" && !item.text.trim() && !item.pictures) continue;
      if (item.type === "answer") {
        const asked = open.get(item.call);
        if (asked) Object.assign(asked.entry, { ok: asked.failed ? false : item.ok }, item.pictures && { pictures: item.pictures.length });
        if (asked?.opens) opened.push({ at: asked.entry.at, text: item.text });
        if (asked?.hands && item.ok) entries.push({ type: "text", id: `${id}h`, at: asked.entry.at, text: asked.hands, update: true, hands: true });
        open.delete(item.call);
      } else if (item.type === "runs") {
        runs = { ...runs, ...item.runs };
      } else if (item.type === "call") {
        const summary = summaryOf(item), entry: Tool = { type: "tool", id, at: item.at, name: item.name, summary, ...isSaid(item, summary) && { says: true }, ok: null, detail: true };
        entries.push(entry);
        words = null;
        open.set(item.call, { entry, line: line.at, opens: opens(item.input), hands: item.hands });
        shown.push(shownOf(item.input) ?? "");
      } else {
        const { during: _during, call: _call, same, pictures, ...said } = item, entry = { ...said, ...pictures && { pictures: pictures.length } }, told = same === undefined ? -1 : entries.findIndex((known) => known.id === same);
        if (told >= 0) { entries[told] = { id: same!, ...entry }; continue; }
        // it begins a turn as a person's words do, and is drawn as what it is
        const notes = entry.type === "user" && !entry.pictures ? typedByCore(entry.text) : null;
        const own: Entry = { id: same ?? id, ...entry };
        entries.push(...notes?.map((note, n): Entry => ({ type: "note", id: n ? `${id}n${n}` : id, at: entry.at, ...note })) ?? [own]);
        words = own.type === "text" ? own : null;
        // a person ran it in the agent's own shell, which may answer much later
        if (ran && entry.type === "note" && entry.of === "output") opened.push({ at: entry.at, text: entry.text });
        ran = entry.type === "user" && entry.text.startsWith("!") && isOpening(entry.text) ? line : null;
        if (entry.type === "user" || entry.type === "text") shown.push(...entry.text.split("\n"));
        // a call that a message follows was given up
        if (entry.type === "user") { open.clear(); leaves(entry.text); }
      }
    }
  }
  const waiting = Math.min(end, ran?.at ?? end, ...[...open.values()].map(({ line }) => line));
  // what waits stands lowest on the screen before it is said here. Few lines of it, as its agent may have ended with it since
  return { entries, shown: [...shown, ...waits.slice(-3).map((text) => text.split("\n")[0]!)].filter(Boolean), before, after: String(waiting), ...runs && { runs }, ...opened.length > 0 && { opened } };
}

/** How far a record was followed, how large it was then, and what it told: `far` where all of it was read, or as much of its end as somebody looks through. `ran`: by its messages, what it ran before each. */
interface Followed { work: Work; end: number; size: number; far: boolean; ran: Map<string, Runs | undefined> }
/** Where somebody goes back to before a message, nothing that was said from there on tells what it runs. */
function goesBack({ work, ran }: Followed, here: Place | null): void {
  if (!here || "notes" in here) return;
  const isOut = "without" in here, id = isOut ? here.without : here.id;
  if (isOut || (here.prompt && ran.has(id))) {
    const ids = [...ran.keys()];
    work.runs = ran.get(id);
    for (const one of ids.slice(Math.max(0, ids.indexOf(id)))) ran.delete(one);
  }
  if (!isOut && (here.prompt || here.parent === null) && !ran.has(id)) ran.set(id, work.runs);
}
/** So many are followed at most: one that is dropped is read anew from where its last turn began. */
const FOLLOWED = 200;
/** What a record tells from where its last turn began, if that is not too far back. `far`: whoever follows it reads all of it, a piece at a time. */
async function started(linesIn: (from: number, to: number) => Promise<readonly Line[]>, size: number, tell: (line: Json) => Told[], steers: boolean, far: boolean): Promise<Followed> {
  /** `whole`: it is told all from the first line on. Whoever begins further down has to know as well whose record it is. */
  const begin = async (whole: boolean): Promise<Work> => {
    const work = new Work(whole, steers), [first] = whole ? [] : await linesIn(0, Math.min(size, WINDOW / 16));
    for (const item of first ? tell(first.value) : []) if (item.type === "own") work.take(item);
    return work;
  };
  if (far) { const end = Math.max(0, size - LONG); return { work: await begin(end === 0), end, size, far, ran: new Map() }; }
  let told: Told[] = [], end: number | undefined, start = size;
  for (let window = WINDOW, to = size; start > Math.max(0, size - LONG) && !begunIn(told, steers); window = Math.min(window * 4, WIDE)) {
    start = Math.max(0, start - window);
    const lines = await linesIn(start, to);
    end ??= lines.at(-1)?.end;
    told = [...lines.flatMap(({ value }) => tell(value)), ...told];
    // the line in whose midst this began comes whole with the next ones
    to = lines[0]?.at ?? to;
  }
  const work = await begin(start === 0);
  for (const item of told) work.take(item);
  return { work, end: end ?? start, size, far, ran: new Map() };
}

export async function reading<Result>(record: string, read: (file: FileHandle, size: number) => Promise<Result>): Promise<Result> {
  // whoever reads a pipe waits for somebody who writes
  await using file = await open(record, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  const own = await file.stat();
  if (!own.isFile()) throw new Error("This is no ordinary file");
  return await read(file, own.size);
}
/** What a record has got since this `end`; without that its last lines, as far back as one is `wanted`. */
export const newestOf = (record: string, end: number | undefined, wanted: (line: Json) => boolean): Promise<Line[]> => reading(record, async (file, size) => {
  if (end !== undefined && end <= size) return await linesIn(file, end, size);
  for (let window = WINDOW / 4; ; window *= 4) {
    const start = Math.max(0, size - window), lines = await linesIn(file, start, size);
    if (start === 0 || window >= LONG || lines.some(({ value }) => wanted(value))) return lines;
  }
});
/** What a record begins with, as far as one is `wanted`: a message with a picture makes one long line. */
export const oldestOf = (record: string, wanted: (line: Json) => boolean): Promise<Line[]> => reading(record, async (file, size) => {
  for (let window = WINDOW / 16; ; window *= 4) {
    const lines = await linesIn(file, 0, Math.min(size, window));
    if (window >= Math.min(size, WIDE) || lines.some(({ value }) => wanted(value))) return lines;
  }
});
/** All of a small file beside a record. */
export const beside = (path: string): Promise<string> => reading(path, async (file, size) => { if (size > 1_000_000) throw new Error("This is too large"); return await file.readFile("utf8"); });

/** `about`: what the first and the last lines of a file say of it. Without a title it is called by the first words of the person's. */
export function jsonlRecords({ of, tell: told, place: placed = () => null, about = () => null, steers = false, copied, leans, joins: joined, choices = false, heads = false, namedInLines = false }: {
  of: Records["of"]; /** Its lines do not say of a message that it got in on the way of a turn. */ steers?: boolean; tell: (line: Json) => Told[]; place?: (line: Json) => Place | null;
  about?: (record: string, lines: readonly Json[]) => Promise<Named | null> | Named | null;
  /** By the first line of a record, whether another one is of a conversation that it was given a copy of, before its own lines. */
  copied?: (first: Json, line: Json) => boolean;
  /** Whether other lines have a say in what this one tells, so that it is asked for that each time. */
  leans?: (told: readonly Told[]) => boolean;
  /** For a program that writes one message in several lines: a line with what it has to know of the one before it, which has been told of its own. */
  joins?: (line: Json, last: Json | undefined) => Json;
  /** The program can change its model or effort while a reply is in flight. */
  choices?: boolean;
  /**
   * A line says of what it runs only what is new: so its newest page tells with its own lines what those before it say of that, the
   * last of them that a screen shows, and when a person wrote last, as if all of the record were read; and the lines it is known
   * by are told without a page (`known`). For records in which no line takes another one back or tells an entry anew, and none
   * tells of a message that waits: what they say is followed line by line as they grow.
   */
  heads?: boolean;
  /** What a record is called stands in its own lines alone: it is read for that once while the file is the same, as the shared newest page is. */
  namedInLines?: boolean;
}): Omit<Records, "work"> & { work(record: string, far?: boolean): Promise<Work> } {
  /** A line of a shape that is not known tells nothing, and keeps nobody from reading the others. */
  const tell = (line: Json): Told[] => { try { return told(line); } catch { return []; } };
  const place = (line: Json): Place | null => { try { return placed(line); } catch { return null; } };
  const joins = (line: Json, last: Json | undefined): Json => { try { return joined!(line, last); } catch { return line; } };
  /** These lines, each behind those before it. Whoever reads begins somewhere else, so that is looked for in the file, and kept by nobody from one read to the next. */
  const behind = async (file: FileHandle, lines: readonly Line[]): Promise<readonly Line[]> => {
    if (!joined || lines.length === 0) return lines;
    const { at } = lines[0]!;
    let last: Json | undefined;
    for (const { value } of at > 0 ? await linesIn(file, Math.max(0, at - BEFORE), at) : []) last = joins(value, last);
    return lines.map((line) => ({ ...line, value: last = joins(line.value, last) }));
  };
  /** Lines as they are kept: what each tells, as an agent writes much more in it. */
  const taken: Take = async (file, lines) => (await behind(file, lines)).map(({ at, end, value }) => { const told = tell(value); return { at, end, value: { place: place(value), ...leans?.(told) ? { line: value } : { told } } }; });
  const toldBy = ({ line, told }: Json): Told[] => line ? tell(line) : told, placeBy = (value: Json): Place | null => value["place"];
  /** A selection wins over the level used by a reply. On a delta, look also in the lines already
   * read before its cursor. A footer that caught up with a model switch may be the only change. */
  const selected = (page: Stretch, lines: readonly Line[]): Stretch => {
    if (!choices) return page;
    let reply: Runs | undefined, switched: Runs | undefined;
    for (let i = lines.length - 1; i >= 0; i--) {
      const item = toldBy(lines[i]!.value).find((one) => one.type === "runs");
      if (!item) continue;
      // A level for the new model can be written just before the switch itself.
      if (switched && (!item.choice || item.runs.model?.id !== switched.model?.id)) break;
      if (!item.choice) { reply ??= item.runs; continue; }
      if (item.runs.effort !== undefined) return { ...page, runs: { ...page.runs, ...item.runs } };
      switched = item.runs;
    }
    // A model change alone leaves its level to a reply made with that model or to its footer.
    if (!switched) return page;
    return { ...page, runs: reply && reply.model?.id === switched.model?.id ? reply : switched };
  };
  /** By record, where its own lines begin. */
  const begins = new Map<string, number>();
  const beginOf = async (record: string, file: FileHandle, size: number): Promise<number> => {
    if (!copied || begins.has(record)) return begins.get(record) ?? 0;
    let first: Json | undefined, at = 0;
    for (let window = WINDOW / 4; at < size;) {
      const lines = await linesIn(file, at, Math.min(size, at + window));
      first ??= lines[0]?.value;
      const own = lines.find(({ value }) => !copied(first!, value));
      if (own) {
        if (begins.size > FOLLOWED) begins.clear();
        begins.set(record, own.at);
        return own.at;
      }
      // a line that is longer than this, or is still being written
      if (lines.length > 0) [at, window] = [lines.at(-1)!.end, WINDOW]; else if (at + window >= size) break; else window *= 4;
    }
    return at;
  };
  /** What the lines before `lines` tell of the turn that ends in them. */
  const begun = async (file: FileHandle, begin: number, lines: readonly Line[], { files }: { files?: boolean }): Promise<Earlier | null> => {
    if (!files) return null;
    if (!endsIn(lines, toldBy)) return NOTHING;
    const at = lines[0]!.at;
    let told: Told[] = [], start = at;
    for (let window = WINDOW / 4, to = at; start > Math.max(begin, at - LONG) && !told.some(isEnd); window *= 4) {
      start = Math.max(begin, to - window);
      const more = await behind(file, await linesIn(file, start, to));
      told = [...more.flatMap(({ value }) => tell(value)), ...told];
      // the line in whose midst this began comes whole with the next ones
      to = more[0]?.at ?? to;
    }
    return { told, whole: start === begin || told.some(isEnd) };
  };
  /** What these lines say, which stand in their order: each by itself, as none of them changes what another one tells. */
  const saidIn = (lines: readonly Line[]): Said => {
    const marks = new Map<string, readonly [number, number]>(), shown: Said["shown"] = [];
    let runs: Runs | undefined, wrote: number | null | undefined;
    for (const line of lines) {
      const told = stretch([line], toldBy, null, 0, null), stands = [line.at, line.end] as const, person = told.entries.findLast(({ type }) => type === "user");
      if (told.runs) { runs = { ...runs, ...told.runs }; for (const kind of Object.keys(told.runs)) marks.set(kind, stands); }
      if (person) { wrote = person.at; marks.set("wrote", stands); }
      shown.push(...told.shown.map((text) => ({ at: line.at, text })));
    }
    return { runs, marks, shown: shown.slice(-KNOWN), wrote };
  };
  /** What is said by both, the second of which stands behind the first: its word is the later one. */
  const saidBy = (first: Said, then: Said): Said =>
    ({ runs: first.runs || then.runs ? { ...first.runs, ...then.runs } : undefined, marks: new Map([...first.marks, ...then.marks]), shown: [...first.shown, ...then.shown].slice(-KNOWN), wrote: then.wrote === undefined ? first.wrote : then.wrote });
  /** Whether nothing that stands further back could add to it; and whether nothing could to the lines a record is known by. */
  const isAll = ({ runs, shown, wrote }: Said): boolean => wrote !== undefined && shown.length >= KNOWN && runs !== undefined && Object.keys(KINDS).every((kind) => kind in runs);
  const hasLines = ({ shown }: Said): boolean => shown.length >= KNOWN;
  /** By what the bytes at these lines, and the last ones before `till`, are known again: all of a line, or of a long one its two ends. */
  const printed = async (file: FileHandle, marks: Said["marks"], begin: number, till: number): Promise<bigint> => {
    const parts: Buffer[] = [];
    // several of them may be taken from one line
    for (const [at, end] of [...new Map([...marks.values()].map((mark) => [mark[0], mark])).values(), [Math.max(begin, till - SAMPLE), till] as const])
      parts.push(...end - at > 2 * SAMPLE ? [await bytesIn(file, at, at + SAMPLE), await bytesIn(file, end - SAMPLE, end)] : [await bytesIn(file, at, end)]);
    return printOf(Buffer.concat(parts));
  };
  /**
   * What the lines of a record say, up to its last whole one. They are looked through back from the end in pieces, until it is
   * `enough` for who asks, or the record begins, or the place up to which it is known already: so each line is parsed for it
   * once, and after the first look only what the record has got since. `have`: its last lines, where whoever asks has read
   * them. What was found counts again only for the same file, no shorter, whose bytes at the lines it is taken from and before
   * its end of then are as they were: a record that was cut, written anew or replaced is looked through afresh.
   */
  const summed = async (file: FileHandle, size: number, begin: number, enough: (said: Said) => boolean, last: Sum | undefined, have: readonly Line[] = []): Promise<Sum> => {
    const { dev, ino } = await file.stat({ bigint: true }), of = `${dev}:${ino}`;
    const kept = last && last.file === of && size >= last.size && await printed(file, last.marks, begin, last.till) === last.print ? last : undefined;
    /** Goes on back from `to` as far as `low`, a piece at a time, with what the lines there say before `said`, until that is enough. */
    const further = async (low: number, to: number, said: Said, till: number | null): Promise<{ said: Said; back: number; till: number | null }> => {
      // each piece is read once, so only the last one is more than was asked for: they grow slowly
      for (let start = to, window = SAMPLE; to > low && !enough(said); window = Math.min(window * 2, WIDE)) {
        start = Math.max(low, start - window);
        const lines = await taken(file, await linesIn(file, start, to));
        // a line that is longer than this piece comes whole with the next ones; at the lowest there is nothing but that
        if (lines.length === 0) { if (start > low) continue; to = low; break; }
        till ??= lines.at(-1)!.end;
        said = saidBy(saidIn(lines), said);
        to = start = lines[0]!.at;
      }
      return { said, back: to, till };
    };
    // what it has got since: the lines at hand, and those between them and what is known
    const low = kept?.till ?? begin, mine = have.filter(({ at }) => at >= low);
    const since = have.length === 0 ? await further(low, size, UNSAID, null) : mine.length === 0 ? { said: UNSAID, back: low, till: null } : await further(low, mine[0]!.at, saidIn(mine), mine.at(-1)!.end);
    let { said, back, till }: { said: Said; back: number; till: number } = since.till === null ? { said: kept ?? UNSAID, back: kept?.back ?? begin, till: kept?.till ?? begin }
      // where that was enough before it reached what is known, the lines between are not read, and it stands alone
      : kept && since.back === low ? { said: saidBy(kept, since.said), back: kept.back, till: since.till } : { said: since.said, back: since.back, till: since.till };
    // and further back, where somebody asks for more than whoever asked before
    if (!enough(said) && back > begin) ({ said, back } = await further(begin, back, said, till));
    if (kept && said === kept && back === kept.back) return { ...kept, size };
    return { runs: said.runs, shown: said.shown, wrote: said.wrote, marks: said.marks, file: of, size, back, till, print: await printed(file, said.marks, begin, till) };
  };
  /** By record, what its lines say: whoever asks meanwhile waits, as each line is read for it once. */
  const sums = new Map<string, Promise<Sum>>();
  const sumOf = (record: string, file: FileHandle, size: number, begin: number, enough: (said: Said) => boolean, have?: readonly Line[]): Promise<Sum> => {
    const last = sums.get(record), now = (async () => await summed(file, size, begin, enough, await last?.catch(() => undefined), have))();
    // the one asked for last stands last
    sums.delete(record);
    sums.set(record, now);
    if (sums.size > SUMMED) sums.delete(sums.keys().next().value!);
    return now;
  };
  /** What an entry was told as, and for a call the answer to it, if there is one. */
  const found = (record: string, entry: string, end = Infinity): Promise<{ item: Told | undefined; answer?: Extract<Told, { type: "answer" }> }> => reading(record, async (file, size) => {
    size = Math.min(size, end);
    const [at, index] = entry.split(".").map(Number) as [number, number];
    if (!Number.isSafeInteger(at) || at < 0 || at >= size) return { item: undefined };
    let item: Told | undefined, answer: Extract<Told, { type: "answer" }> | undefined;
    const parts = new Set<string | undefined>();
    for (let from = at, window = WINDOW; from < size;) {
      const lines = await behind(file, await linesIn(file, from, Math.min(size, from + window)));
      for (const { value } of lines) {
        const told = tell(value);
        item ??= told[index];
        if (item?.type !== "call") return { item };
        for (const one of told) if (one.type === "answer" && one.call === item.call && !parts.has(one.part)) {
          answer = answer ? { ...answer, text: [answer.text, one.text].filter(Boolean).join("\n") } : one;
          if (one.part === undefined) return { item, answer };
          parts.add(one.part);
        }
      }
      // nothing says of a part that it was the last one
      if (from + window >= size || (answer && from - at > LONG)) break;
      if (lines.length > 0) from = lines.at(-1)!.end; else window *= 4;
    }
    return answer ? { item, answer } : { item };
  });
  /** By record, how large it was and what was said first in it. */
  const firsts = new Map<string, { size: number; first: string | null }>();
  const abouts = new Map<string, { revision: string; lookedAt: number; about: Awaited<ReturnType<Records["about"]>> }>();
  /** By record, how far it was followed: whoever asks meanwhile waits, as the lines come once and in their order. */
  const followed = new Map<string, Promise<Followed>>();
  /** A whole read is commonly requested by the list, chat and writing stream in the same second.
   * Keep the parsed result while the exact file revision is unchanged. The revision includes the
   * inode and change times, so replacing a same-sized transcript cannot reuse it. */
  const wholeReads = new Map<string, { revision: string; size: number; changedAt: number; lookedAt: number; settled: boolean; promise: Promise<Stretch | null> }>();
  let wholeReadBytes = 0;
  const revisionOf = async (record: string): Promise<{ revision: string; size: number; changedAt: number }> => {
    const { dev, ino, size, mtimeNs, ctimeNs } = await stat(record, { bigint: true });
    return { revision: `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`, size: Number(size), changedAt: Math.max(Number(mtimeNs), Number(ctimeNs)) / 1e6 };
  };
  const follow = async (file: FileHandle, size: number, last: Followed | undefined, far: boolean): Promise<Followed> => {
    // nothing new, though its end may be no whole line yet
    if (last?.size === size && (last.far || !far)) return last;
    const now = last && (last.far || !far) && last.end <= size && size - last.end <= LONG ? last : await started(async (from, to) => await behind(file, await linesIn(file, from, to)), size, tell, steers, far || last?.far === true);
    now.size = size;
    for (let window = WINDOW; now.end < size;) {
      const lines = await behind(file, await linesIn(file, now.end, Math.min(size, now.end + window)));
      for (const { value } of lines) { goesBack(now, place(value)); for (const item of tell(value)) now.work.take(item); }
      // a line that is longer than this, or is still being written
      if (lines.length > 0) now.end = lines.at(-1)!.end; else if (now.end + window >= size) break; else window *= 4;
    }
    return now;
  };
  const read: Records["read"] = (record, from = {}) => reading(record, async (file, size) => {
    const begin = await beginOf(record, file, size);
    // one look at the file is one at its lines, however far back they are asked for
    let known: Awaited<ReturnType<typeof newest>> | undefined;
    const near = async (start: number): Promise<Line[]> => {
      if (known && known.from <= start) known.wide = Math.max(known.wide, size - start); else known = await newest(record, file, start, size, taken);
      return known.lines.filter(({ at }) => at >= start);
    };
    if ("after" in from) {
      const after = Number(from.after);
      if (after > size) return null;
      // the line before is needed to see that somebody went back
      let window = WINDOW, all = await near(Math.max(0, after - window));
      while (window < after && !all.some(({ at }) => at < after)) all = await near(Math.max(0, after - (window *= 4)));
      const lines = standing(all, placeBy, after);
      if (!lines) return null;
      const next = lines?.filter(({ at }) => at >= Math.max(after, begin));
      return next ? selected(stretch(next, toldBy, null, all.at(-1)?.end ?? after, await begun(file, begin, next, from)), lines) : null;
    }
    const end = from.before === undefined ? size : Number(from.before);
    for (let window = WINDOW; ; window *= 4) {
      const start = Math.max(begin, end - window), whole = start === begin;
      const all = from.before === undefined ? await near(start) : await taken(file, await linesIn(file, start, end)), lines = standing(all, placeBy, whole ? Infinity : 0);
      // somebody went back to a line before these
      if (!lines) continue;
      const first = whole ? 0 : closed(lines, toldBy);
      const cut = whole ? null : String(first > 0 ? lines[first - 1]!.end : lines[0]?.at ?? start);
      const own = lines.slice(first), read = (earlier: Earlier | null): Stretch => selected(stretch(own, toldBy, cut, all.at(-1)?.end ?? start, earlier), lines);
      if (whole) return read(from.files ? NOTHING : null);
      const page = read(null);
      if (page.entries.length < PAGE) continue;
      const now = from.files ? read(await begun(file, begin, own, from)) : page;
      if (!heads || (from.before !== undefined && !from.retained)) return now;
      // the newest page, with what the lines before it say: of two words on the same the later one counts, and the page's are the latest
      // A rewind's parent ends at a byte boundary. Do not use a summary of the discarded tail.
      const said = from.retained ? await summed(file, end, begin, isAll, undefined, all) : await sumOf(record, file, size, begin, isAll, all);
      const top = own[0]!.at, above = said.shown.flatMap(({ at, text }) => at < top ? [text] : []);
      // of those lines as many as its own lack: so whoever followed the record tells what somebody tells who reads it first
      return { ...now, shown: [...above.slice(Math.max(0, above.length + now.shown.length - KNOWN)), ...now.shown], ...(said.runs || now.runs) && { runs: { ...said.runs, ...now.runs } }, ...said.wrote !== undefined && !now.entries.some(({ type }) => type === "user") && { wrote: said.wrote } };
    }
  });
  // The list can ask for the same end in several panes at once. Share only the requests
  // made before opening the file. Even a second look at the same size must check its bytes again.
  const pending = new Map<string, ReturnType<Records["read"]>>();
  return {
    of,
    async work(record, far = false) {
      const last = followed.get(record), now = (async () => { const before = await last?.catch(() => undefined); return await reading(record, (file, size) => follow(file, size, before, far)); })();
      // the one asked for last stands last
      followed.delete(record);
      followed.set(record, now);
      if (followed.size > FOLLOWED) followed.delete(followed.keys().next().value!);
      return (await now).work;
    },
    read(record, from = {}) {
      if ("after" in from || from.before !== undefined || from.files) return read(record, from);
      const queued = pending.get(record);
      if (queued) return queued;
      const next = new Promise<void>((resolve) => setImmediate(resolve)).then(async () => {
        pending.delete(record);
        const lookedAt = Date.now(), info = await revisionOf(record), cached = wholeReads.get(record);
        if (cached?.revision === info.revision && cached.settled && !leans && cached.lookedAt - info.changedAt >= SETTLED_MS) return cached.promise;
        if (cached) { wholeReads.delete(record); wholeReadBytes -= cached.size; }
        if (info.size > KEPT) return read(record);
        const entry: { revision: string; size: number; changedAt: number; lookedAt: number; settled: boolean; promise: Promise<Stretch | null> } = { ...info, lookedAt, settled: false, promise: Promise.resolve(null) };
        entry.promise = read(record).catch((error: unknown) => {
          if (wholeReads.get(record) === entry) { wholeReads.delete(record); wholeReadBytes -= entry.size; }
          throw error;
        }).finally(() => { entry.settled = true; });
        wholeReads.set(record, entry); wholeReadBytes += entry.size;
        while (wholeReadBytes > KEPT) {
          const oldest = wholeReads.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          const removed = wholeReads.get(oldest)!;
          wholeReads.delete(oldest); wholeReadBytes -= removed.size;
        }
        return entry.promise;
      });
      pending.set(record, next);
      return next;
    },
    first: (record) => reading(record, async (file, size) => {
      // somebody may go back to before it at any later line
      if (size > WIDE) return null;
      const known = firsts.get(record);
      if (known?.size === size) return known.first;
      const lines = standing(await behind(file, await linesIn(file, await beginOf(record, file, size), size)), place, Infinity)!;
      // a command that somebody began with says nothing of what it is about
      const said = stretch(lines, tell, null, size, null).entries.find((entry) => entry.type === "user" && /^\s*[^\s/!]/.test(entry.text)), first = said && "text" in said ? titled(said.text) : null;
      if (firsts.size > FOLLOWED) firsts.clear();
      firsts.set(record, { size, first });
      return first;
    }),
    detail: async (record, entry, end) => {
      const { item, answer } = await found(record, entry, end);
      return item?.type === "call" ? { given: item.input, answer: answer?.text ?? null, call: item.call } : null;
    },
    picture: async (record, entry, n, end) => {
      const { item, answer } = await found(record, entry, end), { pictures } = answer ?? (item && "pictures" in item ? item : {});
      return pictures?.[n] ?? null;
    },
    ...heads && { known: (record: string): Promise<string[]> => reading(record, async (file, size) => (await sumOf(record, file, size, await beginOf(record, file, size), hasLines)).shown.map(({ text }) => text)) },
    // it only grows
    mark: async (record) => String((await stat(record)).size),
    size: async (record) => (await stat(record)).size,
    about: (record) => reading(record, async (file, size) => {
      // the same file, as long and written when it was; looked at early after that, its times may not tell a second change
      const lookedAt = Date.now(), stood = namedInLines ? await file.stat({ bigint: true }) : undefined, kept = stood && abouts.get(record);
      const revision = stood && `${stood.dev}:${stood.ino}:${size}:${stood.mtimeNs}:${stood.ctimeNs}`;
      if (stood && kept && kept.revision === revision && kept.lookedAt - Math.max(Number(stood.mtimeNs), Number(stood.ctimeNs)) / 1e6 >= SETTLED_MS) return kept.about;
      const keep = (about: Awaited<ReturnType<Records["about"]>>): typeof about => {
        if (revision === undefined) return about;
        if (abouts.size > FOLLOWED) abouts.clear();
        abouts.set(record, { revision, lookedAt, about });
        return about;
      };
      // a picture in the first message makes one long line of it
      for (let first = WINDOW; ; first *= 4) {
        const head = await linesIn(file, 0, Math.min(size, first)), tail = size > first ? await linesIn(file, Math.max(first, size - WINDOW), size) : [];
        const lines = [...head, ...tail].map(({ value }) => value), known = await about(record, lines);
        const said = known && !known.title ? lines.flatMap(tell).flatMap((item) => item.type === "user" ? typedByCore(item.text)?.[0]!.text ?? item.text : []) : [];
        // a command that somebody began with says nothing of what it is about
        const named = known && (known.title || said.find((text) => !/^[/!]/.test(text))), title = named || said[0];
        if (known && title && (named || first >= Math.min(size, WIDE))) return keep({ ...known, title: titled(title), at: (await file.stat()).mtimeMs });
        if (first >= Math.min(size, WIDE)) return keep(null);
      }
    }),
  };
}

export type Named = Omit<About, "title" | "at"> & { title?: string | null | undefined };

/** What a program put between tags of its own. */
export const unescaped = (text: string): string => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

/** A title in one line, as long as one is read. */
export const titled = (text: string): string => text.trim().replace(/\s+/g, " ").slice(0, 200);
