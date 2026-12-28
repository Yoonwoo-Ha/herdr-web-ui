import { closeSync, constants, fchmodSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import * as z from "zod/mini";

/** So large a file is changed at the most, and so much is put into it: all of Ovis waits for that. */
const MOST_FILE = 20_000_000, isLarge = (): Error => new Error("This is too large to be written in this way.");
/** As Claude calls them and what it says with them, so that the card and ./allows.ts know them. */
const Write = z.object({ file_path: z.string(), content: z.string() });
const Edit = z.object({ file_path: z.string(), old_string: z.string().check(z.minLength(1)), new_string: z.string(), replace_all: z.optional(z.boolean()) });

/** The place itself: what stood on the card is what is written to, and no link leads elsewhere. */
function placeOf(path: string): string {
  if (!isAbsolute(path) || normalize(path) !== path || path.endsWith("/")) throw new Error("It needs the whole path of a file.");
  let folder: string;
  try { folder = realpathSync.native(dirname(path)); } catch { throw new Error("The folder of this file is not there."); }
  const place = join(folder, basename(path)), is = lstatSync(place, { throwIfNoEntry: false });
  if (is?.isSymbolicLink()) throw new Error("This is a link. Give the path of the file that it leads to.");
  if (place !== path) throw new Error(`A link is on the way there. The file is ${place}: call again with that path.`);
  if (is && (!is.isFile() || is.nlink !== 1)) throw new Error("This is no ordinary file, or it has a second name.");
  return place;
}
/** Which file this is, and as it was last changed. */
const markOf = (path: string): string => { const is = lstatSync(path, { throwIfNoEntry: false, bigint: true }); return is ? [is.dev, is.ino, is.size, is.mtimeNs].join() : ""; };
/** Puts the text there whole, or leaves all as it is. `mark`: of the file that is to be replaced. */
function put(place: string, text: string, mark: string): void {
  if (Buffer.byteLength(text) > MOST_FILE) throw isLarge();
  const beside = join(dirname(place), `.${basename(place).slice(0, 100)}.${crypto.randomUUID().slice(0, 8)}`), mode = mark ? lstatSync(place).mode & 0o777 : undefined;
  const file = openSync(beside, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o666);
  try {
    try {
      if (mode !== undefined) fchmodSync(file, mode);
      for (let left = Buffer.from(text); left.length;) left = left.subarray(writeSync(file, left));
    } finally { closeSync(file); }
    // and its folder is the one that it was
    if (markOf(place) !== mark || placeOf(place) !== place) throw new Error("The file was changed by somebody meanwhile. Read it again.");
    renameSync(beside, place);
  } catch (error) { rmSync(beside, { force: true }); throw error; }
}

/** Does what `Write` or `Edit` says, and tells it in a line. Throws where nothing was written. */
export function writes(tool: string, input: unknown): string {
  if (tool === "Write") {
    const { file_path, content } = Write.parse(input), place = placeOf(file_path);
    put(place, content, markOf(place));
    return `Written: ${place}`;
  }
  const { file_path, old_string, new_string, replace_all = false } = Edit.parse(input), place = placeOf(file_path), mark = markOf(place);
  if (!mark) throw new Error("This file is not there.");
  if (lstatSync(place).size > MOST_FILE) throw isLarge();
  const bytes = readFileSync(place), text = bytes.toString();
  if (!Buffer.from(text).equals(bytes)) throw new Error("This is no text.");
  let count = 0;
  for (let at = text.indexOf(old_string); at >= 0 && (replace_all || count < 2); at = text.indexOf(old_string, at + old_string.length)) if ((count += 1) * new_string.length > MOST_FILE) throw isLarge();
  if (count === 0 || (count > 1 && !replace_all)) throw new Error(count === 0 ? "The old words are not in this file, just as they were given." : `The old words are more than once in this file. Give more of what stands around them, or replace all.`);
  put(place, text.split(old_string).join(new_string), mark);
  return `Changed ${count === 1 ? "once" : `${count} times`}: ${place}`;
}
