import { constants, type Dirent, lstatSync } from "node:fs";
import { type FileHandle, open, opendir, readlink } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { opens, shut } from "./allows.ts";

/** So much of a file is read and told, so many lines and names, and so long is looked for them. */
const MOST_FILE = 20_000_000, MOST_TOLD = 60_000, MOST_LINES = 2_000, MOST_LINE = 2_000, MOST_FOUND = 200, MOST_NAMES = 100_000, MOST_MS = 10_000;
/** Nobody looks for their own words in these. */
const PASSED = new Set(["node_modules", ".git", ".cache", ".venv", "__pycache__"]);
const path = z.string().check(z.maxLength(4_096)), GIVEN = {
  read: z.strictObject({ path, from: z.optional(z.int().check(z.positive())), lines: z.optional(z.int().check(z.positive())) }),
  list: z.strictObject({ path }),
  search: z.strictObject({ path, words: z.string().check(z.minLength(1), z.maxLength(1_000)), files: z.optional(z.string().check(z.maxLength(200))) }),
};
const PATH = { type: "string", description: "The whole path" };
/** What an agent without tools of its own reads with. None of them asks, and none says anything of a place that is closed to it but that. */
export const LOOKS = [
  { name: "read", description: "Reads a text file.", inputSchema: { type: "object", additionalProperties: false, required: ["path"], properties: { path: PATH, from: { type: "integer", description: "The first line, 1 without it" }, lines: { type: "integer", description: `So many lines, at most ${MOST_LINES}` } } } },
  { name: "list", description: "Names what is in a folder. A folder has / behind its name.", inputSchema: { type: "object", additionalProperties: false, required: ["path"], properties: { path: PATH } } },
  { name: "search", description: "Looks for words, just as they are written, in the text files of a folder and of all below it.", inputSchema: { type: "object", additionalProperties: false, required: ["path", "words"], properties: { path: PATH, words: { type: "string" }, files: { type: "string", description: "Only in files that are called so, such as *.md" } } } },
] as const;

/** The same of all, so that nobody learns what is there. */
const NO = "This is not there, it is no text or too large, or it is closed to you. Look for no way around that.";
/** Whether what was opened lies at this place, and that may be read: a folder on the way may have been another one for just that moment. */
export async function isAt(file: FileHandle, place: string, closed: () => readonly string[]): Promise<boolean> {
  const isOpen = (): boolean => opens(place, closed()) === place;
  if (!isOpen() || process.platform === "win32") return isOpen();
  if (process.platform === "linux") return await readlink(`/proc/self/fd/${file.fd}`) === place;
  const its = await file.stat({ bigint: true }), there = lstatSync(place, { bigint: true });
  return its.dev === there.dev && its.ino === there.ino && isOpen();
}
/** The file as it is, whatever comes in its place meanwhile: it is judged by where the opened one lies. */
async function opened(place: string, closed: () => readonly string[]): Promise<{ file: FileHandle; text: string } | null> {
  const file = await open(place, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!file) return null;
  try {
    const is = await file.stat();
    // one with a second name may be a key by its first
    if (is.isFile() && is.nlink === 1 && is.size <= MOST_FILE && await isAt(file, place, closed)) {
      // as long as it was: it may grow meanwhile
      const all = Buffer.alloc(is.size);
      let got = 0;
      for (let more = 1; more > 0 && got < all.length; got += more) more = (await file.read(all, got, all.length - got, got)).bytesRead;
      const bytes = all.subarray(0, got);
      if (!bytes.subarray(0, 8_000).includes(0)) return { file, text: bytes.toString() };
    }
  } catch { /* as if it were not there */ }
  await file.close();
  return null;
}
async function textOf(place: string, closed: () => readonly string[]): Promise<string | null> {
  const is = await opened(place, closed);
  await is?.file.close();
  return is?.text ?? null;
}
/** What is right in a folder that is still the one it was judged to be once all of it is read, without a name of what is closed. */
async function* inside(place: string, closed: () => readonly string[]): AsyncGenerator<Dirent> {
  const all: Dirent[] = [], folder = process.platform === "win32" ? null : await open(place, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    // where the system has a name for what is open, that very one is read
    for await (const one of await opendir(folder && process.platform === "linux" ? `/proc/self/fd/${folder.fd}` : place)) if (all.push(one) >= MOST_NAMES) break;
    if (folder ? !await isAt(folder, place, closed) : opens(place, closed()) !== place) return;
  } finally { await folder?.close(); }
  const isClosed = shut(closed());
  for (const one of all) if (!isClosed(join(place, one.name))) yield one;
}
const short = (line: string): string => line.length > MOST_LINE ? `${line.slice(0, MOST_LINE)} …` : line;
/** As many of these lines as may be told, and a word where that is not all. */
function told(lines: readonly string[], more: string): string {
  let size = 0;
  const some = lines.findIndex((line) => (size += line.length + 1) > MOST_TOLD);
  return some < 0 ? lines.join("\n") : [...lines.slice(0, some), more].join("\n");
}

/** Does what one of `LOOKS` was called for. Throws what it did not do. */
export async function look(tool: string, input: unknown, closed: () => readonly string[]): Promise<string> {
  const given = Object.hasOwn(GIVEN, tool) ? GIVEN[tool as keyof typeof GIVEN].safeParse(input) : null;
  if (!given?.success) throw new Error("There is no such tool, or it was called with something else than it takes.");
  const place = opens(given.data.path, closed());
  if (place === null) throw new Error(NO);
  if (tool === "list") {
    const names: string[] = [];
    try { for await (const one of inside(place, closed)) if (names.push(one.isDirectory() ? `${one.name}/` : one.name) >= MOST_LINES) { names.push("… and more"); break; } } catch { throw new Error(NO); }
    return told(names.sort(), "… and more") || "It is empty.";
  }
  if (tool === "read") {
    const { from = 1, lines = MOST_LINES } = given.data as z.infer<typeof GIVEN.read>, text = await textOf(place, closed);
    if (text === null) throw new Error(NO);
    const all = text.replace(/\n$/, "").split("\n"), some = all.slice(from - 1, from - 1 + Math.min(lines, MOST_LINES)).map((line, at) => `${from + at}\t${short(line)}`);
    return `${told(some, "… cut here: read the rest by from")}${from - 1 + some.length < all.length ? `\n(${all.length} lines in all)` : ""}`;
  }
  const { words, files = "*" } = given.data as z.infer<typeof GIVEN.search>, found: string[] = [], end = Date.now() + MOST_MS, called = new Bun.Glob(files), folders = [place];
  let isAll = true;
  for (let folder = folders.pop(); folder !== undefined && isAll; folder = folders.pop()) try {
    for await (const one of inside(folder, closed)) {
      if (found.length >= MOST_FOUND || Date.now() > end) { isAll = false; break; }
      const at = join(folder, one.name);
      // a link is not gone after: what it leads to is found where it lies
      if (one.isDirectory()) { if (!PASSED.has(one.name) && opens(at, closed()) === at) folders.push(at); } else if (one.isFile() && called.match(one.name)) {
        const text = await textOf(at, closed);
        if (text?.includes(words)) for (const [n, line] of text.split("\n").entries()) if (line.includes(words) && found.push(`${at}:${n + 1}: ${short(line)}`) >= MOST_FOUND) break;
      }
    }
  } catch { /* one that may not be opened */ }
  return `${told(found, "… and more") || "Nothing was found."}${isAll ? "" : "\n(Not all was looked through. Take a folder further down, or name the files.)"}`;
}
