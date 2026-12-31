/** Where Claude keeps its conversations: each in a file, and those of a folder under a name that it makes of that, or under one of somebody's own. */
import { readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { real } from "../homes.ts";
import { type Json, oldestOf } from "../jsonl.ts";

/** The name of the folder that Claude keeps what is said in this one in. */
export function projectOf(at: string): string {
  // macOS may name a folder with its letters taken apart, and Claude puts them together first
  const folder = at.normalize("NFC");
  let project = folder.replace(/[^A-Za-z0-9]/g, "-"), hash = 0;
  // Claude cuts a long name, and tells it apart by a sum of the whole path
  if (project.length > 200) {
    for (let i = 0; i < folder.length; i++) hash = (hash * 31 + folder.charCodeAt(i)) | 0;
    project = `${project.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
  }
  return project;
}
export const recordsIn = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".jsonl")).map((name) => join(folder, name));

/** So many are told at most, the newest first, and so many are looked into at a time. At one go only so many are that nobody has looked into yet, as each is read for that: the next one gets further. */
const MOST = 100, AT_ONCE = 50, READ = 2_000;
/** By record, where it was said: what it begins with never changes. */
const places = new Map<string, string>();
async function placeOf(record: string): Promise<string | undefined> {
  const known = places.get(record), says = ({ cwd }: Json): boolean => typeof cwd === "string";
  if (known !== undefined) return known;
  const place: string | undefined = (await oldestOf(record, says)).find(({ value }) => says(value))?.value["cwd"];
  if (places.size >= 10 * READ) places.clear();
  if (place !== undefined) places.set(record, place);
  return place;
}

/**
 * All that was said in a folder. Claude makes the same name of `my-shop` and `my_shop`, and under one of somebody's own
 * (`CLAUDE_CODE_PROJECT_DIR_NAME`) lies whatever was said while that was set. So each is asked where it was said, and only those of this folder
 * count. A name that begins as the whole path of a folder on this disk does was made of one, and need not be looked into.
 */
export async function saidIn(projects: string, folder: string): Promise<string[]> {
  const [names = [], tops = []] = await Promise.all([projects, "/"].map((at) => readdir(at).catch((): string[] => [])));
  const own = projectOf(folder), begins = tops.map((top) => `${projectOf(`/${top}`)}-`), isMade = (name: string): boolean => process.platform === "win32" ? /^(?:[a-z]-|-)-/i.test(name) : begins.some((begin) => `${name}-`.startsWith(begin));
  const here = await real(folder), spelled = new Map<string, Promise<string>>(), found: string[] = [];
  const isHere = async (record: string): Promise<boolean> => {
    const place = await placeOf(record).catch(() => undefined);
    // one that says nothing of that is of the folder that its name was made of
    if (place === undefined) return dirname(record) === join(projects, own);
    if (!spelled.has(place)) spelled.set(place, real(place));
    return await spelled.get(place) === here;
  };
  // each kind by itself: thousands may lie under a name of somebody's own, and all of them newer
  for (const under of [[own], names.filter((name) => name !== own && !isMade(name))]) {
    const files = (await Promise.all(under.map((name) => recordsIn(join(projects, name))))).flat();
    const all = (await Promise.all(files.map((path) => stat(path).then(({ mtimeMs }) => [{ path, at: mtimeMs }], () => [])))).flat().sort((a, b) => b.at - a.at);
    let room = MOST, reads = READ;
    for (let from = 0; from < all.length && room > 0 && reads > 0; from += AT_ONCE) {
      const some = all.slice(from, from + AT_ONCE);
      reads -= some.filter(({ path }) => !places.has(path)).length;
      const areHere = await Promise.all(some.map(({ path }) => isHere(path))), those = some.flatMap(({ path }, n) => areHere[n] ? [path] : []).slice(0, room);
      room -= those.length;
      found.push(...those);
    }
  }
  return found;
}
