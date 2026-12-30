/** The databases that agents keep what was said in. They are only read, and nothing is left beside them. */
import { constants, Database } from "bun:sqlite";
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";

/** Which file stands there, and how it was written last. */
function standsAs(path: string): string {
  const file = statSync(path, { bigint: true });
  // whoever reads a pipe waits for somebody who writes
  if (!file.isFile()) throw new Error("This is no ordinary file");
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join();
}

/** Whether what is written goes to a log beside it first: the store itself says so. */
function hasLog(path: string): boolean {
  const file = openSync(path, "r"), head = Buffer.alloc(19);
  try { return readSync(file, head, 0, head.length, 0) === head.length && head[18] === 2; } finally { closeSync(file); }
}

/** Whether its program has it open, or did not end as it should: then the log stands beside it, and the index of that. */
const isOpen = (file: string): boolean => existsSync(`${file}-wal`) && existsSync(`${file}-shm`);

/** So often a store is read that is another one each time meanwhile. */
const TRIES = 3;

/**
 * What `read` finds in a program's own database, which that may write to at any time. It answers at once, and may be asked
 * twice.
 *
 * SQLite reads a store with a log only by an index beside it, and makes both files where they are missing, also for somebody
 * who only reads: there they stay. A Mac does not even open such a store then. So one that its program has open, as both are
 * there, is read with its log. Any other is all in one file, and read as one that nobody writes to; where somebody did all the
 * same, what was read may be of two times, and it is read again.
 *
 * Two things stay as they are for whoever only reads. Where the index of a log is missing, as after a crash of the PC or in a
 * copy, what stands in that log alone is told only once its program has opened the store again. And of a program that ends just
 * as its store is read both files may stay there until it ends the next time.
 */
export function readStore<Result>(path: string, read: (store: Database) => Result): Result {
  // they lie beside the store itself, and not beside a link to it
  const file = realpathSync(path);
  for (let tries = 1; ; tries++) {
    const stood = standsAs(file), isLogged = hasLog(file), isAlone = isLogged && !isOpen(file);
    try {
      using store = isAlone ? new Database(`file:${encodeURIComponent(file)}?immutable=1`, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI) : new Database(file, { readonly: true });
      // all that it asks is of one time, also while its program writes on
      const result = store.transaction(() => read(store))();
      if (!isAlone || standsAs(file) === stood) return result;
    } catch (error) {
      // its program may have left just now, with the log that this was to be read by
      if (isAlone ? standsAs(file) === stood : !isLogged || isOpen(file)) throw error;
    }
    if (tries === TRIES) throw new Error("This store changes while it is read");
  }
}
