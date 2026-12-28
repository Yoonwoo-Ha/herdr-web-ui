import { statSync } from "node:fs";

/** A kernel may tell the time of a change only to its tick, of 10 ms at most: a file changed no longer ago than this may change once more and look the same. */
const TICK_MS = 100;
/** Which file stands there, and when anything of it was changed last, which nobody can set as they can the time of its words; undefined where that does not tell it from its next change. */
export const fileAt = (path: string): string | undefined => { try { const { dev, ino, size, ctimeNs, ctimeMs } = statSync(path, { bigint: true }); return Math.abs(Date.now() - Number(ctimeMs)) < TICK_MS ? undefined : `${dev}:${ino}:${size}:${ctimeNs}`; } catch { return undefined; } };

/** What was made of small files that are asked for again and again, `most` of them: each is read again only once it is another one or was changed. `of` tells apart what depends on more than the file. null is never kept: what could not be read for a moment, as with too many files open, may be there at the next look. */
export function whileItStands<T>(most: number): (path: string, read: () => T, of?: string) => T {
  const known = new Map<string, { at: string; value: T }>();
  return (path, read, of = "") => {
    const key = `${path}\0${of}`, at = fileAt(path), last = known.get(key);
    if (at !== undefined && last?.at === at) return last.value;
    // looked at before it is read: one that changes meanwhile is another one at the next look
    const value = read();
    if (at === undefined || value === null) known.delete(key);
    else {
      if (known.size >= most) known.clear();
      known.set(key, { at, value });
    }
    return value;
  };
}
