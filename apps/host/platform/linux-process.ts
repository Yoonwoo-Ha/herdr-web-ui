/**
 * What Linux's /proc tells about a process, read in one way. What a process that is gone, or one that
 * cannot be read, means for a conversation stays each caller's own rule.
 */
import { readdirSync, readFileSync } from "node:fs";

/** The words of a `cmdline` file. Each ends in a NUL, so only the last empty word is none: an argument may be empty. */
export function argvWords(text: string): string[] {
  const words = text.split("\0");
  if (words.at(-1) === "") words.pop();
  return words;
}

/** The live command line of a process, or null when unreadable. */
export function argvOf(pid: number): string[] | null {
  if (process.platform !== "linux") return null;
  try { return argvWords(readFileSync(`/proc/${pid}/cmdline`, "utf8")); } catch { return null; }
}

/** The fields of a `stat` line from the state on (0 state, 1 parent, 2 process group, 19 start); null when it is none. The name before them may hold ") ". */
export function statWords(text: string): string[] | null {
  const close = text.lastIndexOf(") ");
  return close < 0 ? null : text.slice(close + 2).split(" ");
}

/** statWords of a running process, or null when unreadable. */
export function statOf(pid: number): string[] | null {
  try { return statWords(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return null; }
}

/**
 * The children of every thread of a process; throws when they cannot be read. A thread may end meanwhile: "skip" goes
 * on without it, "reread" reads the whole process once more, as its children may have gone to a thread read before.
 * A child that changed threads between two reads is named twice. More than `maxThreads` threads are not read, nor listed again.
 */
export function childrenOf(pid: number, ended: "skip" | "reread", maxThreads = Infinity): number[] {
  const read = () => {
    const tasks = readdirSync(`/proc/${pid}/task`);
    if (tasks.length > maxThreads) throw new RangeError("too many threads");
    return tasks.flatMap((task) => {
      try { return readFileSync(`/proc/${pid}/task/${task}/children`, "utf8").split(/\s+/).filter(Boolean).map(Number); }
      catch (error) {
        if (ended === "skip" && (error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
    });
  };
  if (ended === "skip") return read();
  try { return read(); }
  catch (error) {
    if (error instanceof RangeError) throw error;
    return read();
  }
}
