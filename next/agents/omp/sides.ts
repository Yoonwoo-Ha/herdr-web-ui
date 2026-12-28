import { constants, type Stats } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Side, Sides } from "../../protocol/v1.ts";

/** So many of them are read, the last written first, and no more bytes in all, of one file, in what is kept of a conversation, and in what is told. */
const MOST = 100, LISTED = 2_000, BYTES = 32 * 1024 * 1024, OF_ONE = 16 * 1024 * 1024, KEPT = 4 * 1024 * 1024, TOLD = 1024 * 1024, FOLLOW_UPS = 200, TITLE = 300, TITLE_FILE = 4_096;
const ENTRY = /^entry-([a-zA-Z0-9][\w-]{0,127})\.json$/;

const time = z.number().check(z.gte(0), z.lte(8.64e15));
const said = { question: z.string(), images: z.optional(z.array(z.unknown())), answer: z.string(), status: z.enum(["running", "complete", "cancelled", "error", "interrupted"]), createdAt: time, updatedAt: time, error: z.optional(z.string()) };
/** As omp itself takes them: a file with anything else in it is none of its own. */
const Said = z.strictObject(said), Topic = z.strictObject({ ...said, id: z.string(), leafId: z.nullable(z.string()), followUps: z.optional(z.array(Said)) });

const sideOf = ({ question, answer, status, createdAt, error }: z.infer<typeof Said>): Side => ({ question, answer, state: status, at: createdAt, ...error && { error } });

/** A file as it stood, and what it said: read again once it is another. null: none of omp's, or left out. */
interface Kept { mark: string; side: Omit<Sides["sides"][number], "title"> | null; bytes: number; cut: boolean }
/** By the folder of a conversation, with what was told of it; those looked at last. */
const kept = new Map<string, { files: Map<string, Kept>; told: Sides }>(), FOLDERS = 16;

/** The words of a file; null where it is no plain one, or longer than `most`, as it may become while it is read. */
async function wordsOf(path: string, most: number): Promise<string | null> {
  await using file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const about = await file.stat();
  if (!about.isFile() || about.size > most) return null;
  const bytes = Buffer.alloc(about.size + 1);
  let read = 0;
  for (let more = 1; more > 0 && read < bytes.length; read += more) more = (await file.read(bytes, read, bytes.length - read)).bytesRead;
  return read > about.size ? null : bytes.toString("utf8", 0, read);
}
function read(words: string, id: string): Pick<Kept, "side" | "cut"> {
  let json: unknown;
  try { json = JSON.parse(words); } catch { return { side: null, cut: false }; }
  const { data } = Topic.safeParse(json), all = data?.followUps ?? [];
  return data?.id === id ? { side: { id, ...sideOf(data), more: all.slice(0, FOLLOW_UPS).map(sideOf) }, cut: all.length > FOLLOW_UPS } : { side: null, cut: false };
}

/**
 * What somebody asked beside a conversation with `/btw` and omp answered, the newest first. It keeps that out of the record, in a
 * folder beside it with a file for each, and its title in another one; what a helper was asked so stands further down there and is
 * no part of this. The files are the agent's: no link is followed, and what a file may cost has an end.
 */
export async function sides(record: string): Promise<Sides> {
  const beside = record.replace(/\.jsonl$/, ""), folder = join(beside, "btw-history");
  const isFolder = (path: string): Promise<boolean> => lstat(path).then((about) => about.isDirectory(), () => false);
  if (beside === record || !await isFolder(beside) || !await isFolder(folder)) return { sides: [] };
  const last = kept.get(folder), all = await readdir(folder).catch(() => null);
  // it is there and cannot be read just now
  if (!all) return last?.told ?? { sides: [] };
  const names = all.filter((name) => ENTRY.test(name));
  const found = (await Promise.all(names.slice(0, LISTED).map((name) => lstat(join(folder, name)).then((about): [string, Stats][] => about.isFile() ? [[name, about]] : [], () => [])))).flat().sort(([, one], [, other]) => other.mtimeMs - one.mtimeMs);
  const now = new Map<string, Kept>(), told: { side: Sides["sides"][number]; bytes: number }[] = [];
  let left = BYTES, room = KEPT, more = names.length > LISTED || found.length > MOST;
  for (const [name, { size, mtimeMs, ctimeMs, ino }] of found.slice(0, MOST)) {
    const mark = [size, mtimeMs, ctimeMs, ino].join(), id = ENTRY.exec(name)![1]!;
    let one = last?.files.get(name);
    if (one?.mark !== mark) {
      if (size > Math.min(OF_ONE, left)) { more = true; continue; }
      left -= size;
      // one that cannot be read just now stays as it was, and is tried again
      const words = await wordsOf(join(folder, name), size).catch(() => undefined);
      if (words === null) { more = true; continue; }
      if (words !== undefined) {
        const said = read(words, id), bytes = Buffer.byteLength(JSON.stringify(said.side));
        // one that is longer than all that is told never is
        one = bytes > TOLD ? { mark, side: null, bytes: 0, cut: true } : { mark, ...said, bytes };
      }
      if (!one) continue;
    }
    // what was written last has the room
    if (one.bytes > room) { more = true; break; }
    room -= one.bytes;
    now.set(name, one);
    more ||= one.cut;
    if (!one.side) continue;
    const title = await wordsOf(join(folder, `entry-${id}.title`), TITLE_FILE).then((words) => words?.trim() ?? null, () => "");
    more ||= title === null || title.length > TITLE;
    told.push({ side: { ...one.side, title: title?.slice(0, TITLE) || null }, bytes: one.bytes });
  }
  let free = TOLD;
  const fit = told.sort(({ side: one }, { side: other }) => other.at - one.at || (one.id < other.id ? -1 : 1)).filter(({ bytes }) => bytes <= free && ((free -= bytes), true));
  const answer = { sides: fit.map(({ side }) => side), ...(more || fit.length < told.length) && { more: true } };
  kept.delete(folder);
  kept.set(folder, { files: now, told: answer });
  if (kept.size > FOLDERS) kept.delete(kept.keys().next().value!);
  return answer;
}
