import { readFileSync, readlinkSync } from "node:fs";

/**
 * local patch 15: the folder of a shell whose terminal runs a job in front of it (its tpgid is not the shell): the
 * folder that job started in, where hc names none (it cannot read the program's own /proc) and its own record may
 * keep a folder the shell has since left. Null for a shell in front, or one that cannot be read. Linux only, read
 * synchronously (two small /proc reads) for a snapshot.
 */
export function shellFolderBehindJob(shellPid: number, platform: string = process.platform): string | null {
  if (platform !== "linux" || !Number.isSafeInteger(shellPid) || shellPid <= 0) return null;
  try {
    const text = readFileSync(`/proc/${shellPid}/stat`, "utf8");
    const front = Number(text.slice(text.lastIndexOf(") ") + 2).split(" ")[5]);
    if (!Number.isSafeInteger(front) || front <= 0 || front === shellPid) return null;
    return readlinkSync(`/proc/${shellPid}/cwd`);
  } catch { return null; }
}
