/**
 * The helpers of Claude that were given a name: its team. The record of the one that leads it says when each began, and no notice says that
 * one has ended. Whether one works its own record tells, which lies beside: whoever writes to it, its lead, another one or the person, sets
 * it to work again. That somebody stopped it stands in the record of its lead alone.
 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { readJson } from "../homes.ts";
import { type Json, newestOf, type Told } from "../jsonl.ts";
import type { Work } from "../work.ts";
import type { Worker } from "../worker.ts";

const About = z.object({ taskKind: z.optional(z.string()), name: z.optional(z.string()), teamName: z.optional(z.string()), description: z.optional(z.string()) });
/** What the end of one is told by, where that names it: nothing else that ends is called so, whatever somebody called it. */
export const stopOf = (name: string): string => `stop of @${name}`, restOf = (name: string): string => `rest of @${name}`;

interface Member { id: string; name: string; title: string; stops: string[] }
/** What the record of one tells up to the byte `end`. */
interface View {
  end: number; state: Worker["state"];
  /** When it was started, when it began what it does now or did last, and the last that is told of it. */
  first: number | null; began: number | null; at: number;
  /** What it started in the background and was not told the end of, and when. */
  open: Map<string, number>;
}
type Tell = (line: Json) => readonly Told[];

/** So many folders and records are kept in mind at most. */
const KEPT = 200;
/** One that nothing was heard of for so long is told no more. */
const RECENT_MS = 24 * 3_600_000;
/** Two changes close together may leave a folder with the same time: what was listed counts again only where it had been quiet for so long. */
const QUIET_MS = 2_000;
const folders = new Map<string, { changed: number; quiet: boolean; members: ReadonlyMap<string, Member | null> }>(), views = new Map<string, Promise<View>>();
/** The one asked for last stands last. */
function keep<Value>(all: Map<string, Value>, key: string, value: Value): Value {
  all.delete(key);
  all.set(key, value);
  if (all.size > KEPT) all.delete(all.keys().next().value!);
  return value;
}

/** Who is of the team in a folder of helpers. Each is asked once who it is, as a long conversation may have thousands of them. */
async function membersIn(folder: string): Promise<Member[]> {
  const now = Date.now(), changed = await stat(folder).then(({ mtimeMs }) => mtimeMs, () => null);
  if (changed === null) return [];
  let known = folders.get(folder);
  if (!known?.quiet || known.changed !== changed) {
    const members = new Map<string, Member | null>();
    for (const file of await readdir(folder)) {
      const id = /^agent-([\w-]+)\.meta\.json$/.exec(file)?.[1];
      if (id === undefined) continue;
      const before = known?.members.get(id), about = before === undefined ? await readJson(join(folder, file), About) : null, { name, teamName, description } = about ?? {};
      if (before !== undefined) members.set(id, before);
      // one that cannot be read is still being written
      else if (about) members.set(id, about.taskKind === "in_process_teammate" && name ? { id, name, title: description || name, stops: [id, name, `${name}@${teamName}`].map(stopOf) } : null);
    }
    known = keep(folders, folder, { changed, quiet: now - changed >= QUIET_MS, members });
  }
  return [...known.members.values()].filter((member) => member !== null);
}

/** One that its lead asked to leave does so with this answer, and has no last word. */
const leaves = ({ toolUseResult: result }: Json): boolean => result?.["success"] === true && /^shutdown-/.test(result["request_id"]) && /^Shutdown approved\b/.test(result["message"]);

function take(view: View, line: Json, told: readonly Told[]): void {
  const at = Date.parse(line["timestamp"]) || view.at, has = (is: (item: Told) => boolean): boolean => told.some(is);
  view.first ??= at;
  for (const item of told) if (item.type === "answer" && item.background) view.open.set(item.background, at); else if (item.type === "ended" && item.background !== null) view.open.delete(item.background);
  const state = has((item) => item.type === "note" && item.failed === true) ? "failed" : has((item) => item.type === "note" && item.of === "stop") ? "cancelled"
    : leaves(line) || has(({ type }) => type === "over") ? "done" : has(({ type }) => type === "asked") ? "runs" : null;
  if (state === null) return;
  if (leaves(line)) view.open.clear();
  if (view.began === null || (state === "runs" && view.state !== "runs")) view.began = at;
  Object.assign(view, { state, at });
}

/** `changed`: the time of the file, for one in which nothing is said yet. */
async function follow(record: string, size: number, changed: number, last: View | undefined, tell: Tell): Promise<View> {
  if (last?.end === size) return last;
  const view: View = last && last.end < size ? { ...last, open: new Map(last.open) } : { end: 0, state: "runs", first: null, began: null, at: changed, open: new Map() };
  for (const { end, value } of await newestOf(record, view.end || undefined, () => false)) { take(view, value, tell(value)); view.end = end; }
  return view;
}

/** Everybody of the team that the one with this record leads, each with what its own record tells. `whole`: there is none that could not be asked. */
export async function teamOf(record: string, tell: Tell): Promise<{ team: (Member & { view: View })[]; whole: boolean }> {
  const folder = join(record.slice(0, -".jsonl".length), "subagents");
  let whole = true;
  const all = await Promise.all((await membersIn(folder)).map(async (member) => {
    const path = join(folder, `agent-${member.id}.jsonl`), file = await stat(path).catch(() => null);
    // it has not begun yet, or was at it long ago
    if (!file || Date.now() - file.mtimeMs > RECENT_MS) return [];
    const last = views.get(path);
    try {
      return [{ ...member, view: await keep(views, path, (async () => await follow(path, file.size, file.mtimeMs, await last?.catch(() => undefined), tell))()) }];
    } catch { whole = false; return []; }
  }));
  return { team: all.flat(), whole };
}

/** How they stand, by what the record of their lead tells of `ends` as well. */
export function workersOf(team: Awaited<ReturnType<typeof teamOf>>["team"], ends: Work["ends"]): Worker[] {
  return team.map(({ id, title, name, stops, view: { state, first, began, at, open: started } }): Worker => {
    // the next one may have the same name, and what is told by that is of it from then on
    const next = Math.min(...team.flatMap(({ name: other, view }) => other === name && view.first !== null && first !== null && view.first > first ? [view.first] : []));
    const told = (names: readonly string[]) => names.flatMap((name) => ends.get(name) ?? []).filter((end) => end.at < next).sort((one, other) => one.at - other.at);
    // whoever has written to it since then has set it to work again
    const rest = state === "runs" ? told([restOf(name)]).find((end) => end.at >= at) : undefined, stop = told(stops).findLast((end) => first !== null && end.at >= first), isStopped = stop !== undefined && stop.at >= at;
    const works = state === "runs" && !rest, open = [...started].filter(([task, began]) => !ends.get(task)?.some((end) => end.at >= began));
    const about = { id, title: title.slice(0, 300), began, at };
    // who stops it stops all that it had started as well, and nothing where it rested already
    if (isStopped && (works || open.length > 0)) return { ...about, state: "cancelled", ended: stop.at };
    // one that rests waits for the end of what it started
    if (works || (!isStopped && open.some(([, began]) => began > (stop?.at ?? 0)))) return { ...about, state: "runs", ended: null };
    return rest ? { ...about, state: rest.how === "failed" ? "failed" : "done", ended: rest.at } : { ...about, state, ended: at };
  }).sort((one, other) => (other.began ?? 0) - (one.began ?? 0));
}
