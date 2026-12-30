/**
 * Files of this PC for a field of a page in the person's own Chrome. That may be on another computer, which has none of them, and an
 * extension may not name a file to Chrome either: so what is in them goes there, in parts, and the field gets files made of that.
 */
import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename } from "node:path";
import { filePartScript, giveFilesScript, type Script } from "../../../../packages/browser/page-scripts.ts";

/** All of them together may have so many bytes: they go over the line to that computer, and stand in the memory of its page. */
export const MOST_THERE = 32 * 1024 * 1024;
/** So many bytes go at once: whole threes, so that each part is base64 by itself. */
const PART = 255 * 1024;

export class TooLarge extends Error {}

/**
 * Over once the field has them, and it fails where it does not. `asks` has a script run on the field, and answers what that says:
 * undefined where a dialog has opened on it. `may` is asked before each of them, and throws where nothing more is to go there.
 */
export async function putFiles(paths: readonly string[], asks: (script: Script) => Promise<unknown>, may: () => void): Promise<void> {
  const set = crypto.randomUUID(), files: FileHandle[] = [];
  let begun = false;
  try {
    const told: [string, string, number, number][] = [], changed: number[] = [];
    for (const path of paths) {
      // it was looked at before, by where it really stands: a link that has come there since leads elsewhere
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      files.push(file);
      const is = await file.stat(), { size, mtimeMs } = is;
      if (!is.isFile()) throw new Error("it is no ordinary file by now");
      changed.push(mtimeMs);
      told.push([basename(path), Bun.file(path).type.split(";")[0]!, Math.max(0, Math.trunc(mtimeMs)), size]);
    }
    if (told.reduce((all, [, , , size]) => all + size, 0) > MOST_THERE) throw new TooLarge();
    const part = Buffer.alloc(PART);
    // one without a file, for what an earlier set left there, and where all of these are empty
    may();
    begun = true;
    await asks(filePartScript(set, 0, ""));
    for (const [nth, file] of files.entries()) {
      for (let at = 0, size = told[nth]![3]; at < size;) {
        let had = 0;
        for (const most = Math.min(PART, size - at); had < most;) {
          const { bytesRead } = await file.read(part, had, most - had, at + had);
          if (bytesRead === 0) throw new Error("the file ended early");
          had += bytesRead;
        }
        may();
        await asks(filePartScript(set, nth, part.toString("base64", 0, had)));
        at += had;
      }
    }
    for (const [nth, file] of files.entries()) {
      const { size, mtimeMs } = await file.stat();
      if (size !== told[nth]![3] || mtimeMs !== changed[nth]) throw new Error("a file was written to on its way");
    }
    may();
    // it drops what is there by itself. Where a dialog stands in its way it runs once that is closed
    begun = false;
    if (await asks(giveFilesScript(set, told)) === false) throw new Error("the field did not take them");
  } catch (error) {
    // what is there already of them is dropped for an empty set
    if (begun) void asks(filePartScript(crypto.randomUUID(), 0, "")).catch(() => undefined);
    throw error;
  } finally { await Promise.all(files.map((file) => file.close())); }
}
