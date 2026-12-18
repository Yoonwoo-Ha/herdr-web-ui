import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { processStartIdentity } from "../../platform/process-start.ts";
import { controlSocketTarget } from "./codex-daemon.ts";
import { linuxLockKey } from "./codex-held-threads.ts";

export interface SharedDisplayWriters { births: Map<number, number>; requireName: boolean }

// With a shared daemon, Codex 0.178 can drop its state lock at startup and its logs lock when idle.
export function sharedDisplayWriters(home: string, pid: number): SharedDisplayWriters | null {
  if (process.platform !== "linux") return null;
  const uid = process.geteuid?.();
  const directory = (path: string, mask = 0o002) => {
    const dir = lstatSync(path);
    return dir.isDirectory() && dir.uid === uid && !(dir.mode & mask);
  };
  const key = (path: string) => {
    const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return file?.isFile() && file.nlink === 1n && Number(file.uid) === uid ? linuxLockKey(file) : null;
  };
  const folder = join(home, "tmp", "arg0-linux");
  if (realpathSync(folder) !== folder || !directory(home) || !directory(join(home, "tmp"))
    || !directory(folder, 0o077) || !directory(join(home, "thread-writer-locks")) || !directory(`/proc/${pid}`)) return null;
  const logs = key(join(home, "logs_2.sqlite"));
  const state = key(join(home, "state_5.sqlite"));
  if (!logs || !state) return null;
  const launchers = new Set<string>();
  const writers = new Map<number, number>();
  let holdsLogs = false;
  for (const line of readFileSync("/proc/locks", "utf8").split("\n")) {
    const held = /^\d+:\s+(POSIX|FLOCK)\s+ADVISORY\s+(READ|WRITE)\s+(\d+)\s+([0-9a-f]+):([0-9a-f]+):(\d+)\s+(\d+)\s+(\d+|EOF)$/.exec(line);
    if (!held) continue;
    const owner = Number(held[3]);
    const file = `${BigInt("0x" + held[4])}:${BigInt("0x" + held[5])}:${held[6]}`;
    if (held[1] === "FLOCK") {
      if (owner === pid && held[2] === "WRITE" && held[7] === "0" && held[8] === "EOF") launchers.add(file);
      continue;
    }
    // SQLite's shared byte range distinguishes the database from its WAL index.
    if (held[7] !== "1073741826" || held[8] !== "1073742335") continue;
    if (owner === pid) {
      if (file !== logs) return null;
      holdsLogs = true;
    } else if (file === state) {
      const birth = processStartIdentity(owner);
      if (birth !== null && directory(`/proc/${owner}`)) writers.set(owner, birth);
    }
  }
  if (launchers.size !== 1) return null;
  for (const name of readdirSync(folder)) {
    if (!/^codex-arg0[A-Za-z0-9]{6}$/.test(name)) continue;
    const path = join(folder, name);
    if (!directory(path)) continue;
    const lock = key(join(path, ".lock"));
    if (lock && launchers.has(lock)) return { births: writers, requireName: !holdsLogs };
  }
  return null;
}

// A shared daemon can release its SQLite lock while it still owns the thread.
export async function daemonListener(home: string, writer: number): Promise<string | null> {
  const birth = processStartIdentity(writer);
  if (birth === null || lstatSync(`/proc/${writer}`).uid !== process.geteuid?.()) return null;
  const path = await controlSocketTarget(home);
  let listener: string | undefined;
  for (const line of readFileSync("/proc/net/unix", "utf8").split("\n")) {
    const stream = /^\S+:\s+\S+\s+\S+\s+00010000\s+0001\s+01\s+(\d+)\s+(\/.*)$/.exec(line);
    if (!stream || stream[2] !== path) continue;
    if (listener) return null;
    listener = stream[1];
  }
  if (!listener) return null;
  const directory = `/proc/${writer}/fd`;
  const descriptors = readdirSync(directory);
  if (descriptors.length > 512) return null;
  const target = `socket:[${listener}]`;
  for (const fd of descriptors) {
    try {
      if (readlinkSync(`${directory}/${fd}`) !== target) continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      return null;
    }
    return processStartIdentity(writer) === birth ? `${birth}:${listener}` : null;
  }
  return null;
}
