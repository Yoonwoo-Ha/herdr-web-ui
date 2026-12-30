import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { Running } from "../agent.ts";
import { type Home, homesFor } from "../homes.ts";
import { beside, type Json } from "../jsonl.ts";

/** Where Gemini keeps all it has: `GEMINI_CLI_HOME` stands for the person's folder. */
export const geminiHomes = async (running: Pick<Running, "processes" | "past">): Promise<string[]> =>
  (await homesFor(running, ".gemini", "GEMINI_CLI_HOME")).map(({ at, given }: Home) => given === undefined ? at : join(at, ".gemini"));

const same = (folder: string): string => process.platform === "win32" ? resolve(folder).toLowerCase() : resolve(folder);
const inJson = (path: string): Promise<Json> => beside(path).then(JSON.parse).then(Object, () => ({}));
/** What it keeps of a project has a short name, which its list has, or the folder itself where that was lost. */
export async function placesOf(home: string, folder: string): Promise<string[]> {
  const wanted = new Set([same(folder), same(await realpath(folder).catch(() => folder))]), all = join(home, "tmp"), { projects } = await inJson(join(home, "projects.json"));
  const named = Object.entries(Object(projects) as Json).flatMap(([at, name]) => wanted.has(same(at)) && typeof name === "string" && /^[\w-]+$/.test(name) ? [name] : []);
  if (named.length > 0) return named.map((name) => join(all, name));
  const names = await readdir(all).catch(() => []);
  return (await Promise.all(names.map(async (name) => wanted.has(same((await readFile(join(all, name, ".project_root"), "utf8").catch(() => "")).trim() || "/")) ? [join(all, name)] : []))).flat();
}

/** `id`: as much of its name as stands in that of the file. It began between `began` and `until`, which are one where the file says when. */
export interface File { path: string; id: string; began: number; until: number; changed: number }
/** Another Gemini that starts in the same folder removes each file in which nobody has said anything yet, also of one that runs: that writes on without the first line, and its name alone tells the minute. */
export const NAME = /^session-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(?:\d+-)?([\w-]{1,8})\.jsonl?$/;
type Head = Pick<File, "id" | "began" | "until">;
const heads = new Map<string, { ino: number; head: Head | null }>();
async function headOf(path: string, ino: number): Promise<Head | null> {
  const known = heads.get(path), [, hour, minute, id] = NAME.exec(basename(path)) ?? [];
  if (known?.ino === ino || !id) return known?.head ?? null;
  await using file = await open(path);
  const { buffer, bytesRead } = await file.read(Buffer.alloc(16_384), 0, 16_384, 0), text = buffer.toString("utf8", 0, bytesRead), end = text.indexOf("\n");
  // it is being written
  if (end < 0 && bytesRead < 16_384 && path.endsWith("l")) return null;
  const said = (name: string): string => new RegExp(`"${name}":\\s*"([^"]*)"`).exec(end < 0 ? text : text.slice(0, end))?.[1] ?? "", at = Date.parse(`${hour}:${minute}:00Z`), began = said("sessionId") ? Date.parse(said("startTime")) : NaN;
  const head = said("kind") === "subagent" ? null : { id, began: began || at, until: began || at + 60_000 };
  if (heads.size > 5_000) heads.clear();
  heads.set(path, { ino, head });
  return head;
}
/** The conversations of a project, the one that was written to last first. Before it wrote line by line Gemini had each in a `.json`, which it leaves where it goes on in the other. */
export async function filesIn(place: string): Promise<File[]> {
  const chats = join(place, "chats"), names = (await readdir(chats).catch(() => [])).filter((name) => NAME.test(name));
  const files = await Promise.all(names.filter((name) => !names.includes(`${name}l`)).map(async (name): Promise<File[]> => {
    const path = join(chats, name), now = await stat(path).catch(() => null), head = now && await headOf(path, now.ino).catch(() => null);
    return head ? [{ ...head, path, changed: now.mtimeMs }] : [];
  }));
  return files.flat().sort((a, b) => b.changed - a.changed);
}
