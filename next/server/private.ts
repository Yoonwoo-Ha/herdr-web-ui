import { closeSync, openSync, renameSync, rmSync, writeSync } from "node:fs";

/** Writes a file that only its owner reads, whole or not at all. */
export function writePrivate(path: string, text: string): void {
  const beside = `${path}.${process.pid}.tmp`, file = openSync(beside, "w", 0o600);
  try {
    try {
      for (let left = Buffer.from(text); left.length;) left = left.subarray(writeSync(file, left));
    } finally { closeSync(file); }
    renameSync(beside, path);
  } catch (error) { rmSync(beside, { force: true }); throw error; }
}
