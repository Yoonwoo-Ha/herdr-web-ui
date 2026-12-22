import { closeSync, constants, opendirSync, openSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { darwinStartTime } from "../../platform/darwin-process.ts";
import { statWords } from "../../platform/linux-process.ts";

export const LOCK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$/i;

/** Use raw kernel birth times on either side of the lock scan, not rounded ps output. */
export function processIdentity(pid: number): { started: string } | null {
  if (process.platform === "linux") {
    const ticks = statWords(readFileSync(`/proc/${pid}/stat`, "utf8"))?.[19];
    if (!ticks || !/^\d+$/.test(ticks)) return null;
    return { started: `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${ticks}` };
  }
  if (process.platform === "darwin") {
    const micros = darwinStartTime(pid);
    return micros === null ? null : { started: `darwin:${micros}` };
  }
  return null;
}

function presence(path: string): boolean {
  return basename(dirname(path)) === "presence" && LOCK.test(basename(path));
}

/** An open but unconfirmed presence file proves neither a session nor an unused start screen. */
export async function heldPaths(pid: number): Promise<string[] | null> {
  if (process.platform === "darwin") return darwinLocks(pid);
  if (process.platform !== "linux") return null;
  const dir = opendirSync(`/proc/${pid}/fd`);
  const paths: string[] = [];
  try {
    let count = 0;
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (++count > 4096) return null;
      const fd = `/proc/${pid}/fd/${entry.name}`;
      let path: string;
      try { path = readlinkSync(fd); } catch (error) {
        // A descriptor closed before it could be named (including /proc/self/fd's listing).
        // An unreadable descriptor, in contrast, could still hold another lock.
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        throw error;
      }
      if (path.endsWith(" (deleted)") && presence(path.slice(0, -" (deleted)".length))) return null;
      if (!presence(path)) continue;
      const held = statSync(fd, { bigint: true });
      const file = statSync(path, { bigint: true });
      if (!file.isFile() || file.nlink !== 1n || file.dev !== held.dev || file.ino !== held.ino) return null;
      // The descriptor can be inherited, waiting for the lock, or merely open for reading.
      const info = readFileSync(`/proc/${pid}/fdinfo/${entry.name}`, "utf8");
      const exclusive = new RegExp(`^lock:\\s+\\d+: (?:FLOCK|POSIX)\\s+ADVISORY\\s+WRITE\\s+${pid}\\s+[0-9a-fA-F]+:[0-9a-fA-F]+:${file.ino}\\s+0\\s+EOF\\s*$`, "m");
      if (!exclusive.test(info) || readlinkSync(fd) !== path) return null;
      paths.push(path);
    }
  } finally { dir.closeSync(); }
  return paths;
}

async function lsof(args: string[]): Promise<string[] | null> {
  const child = Bun.spawn(["/usr/sbin/lsof", "-nPwX", "-FpfDtin", ...args], {
    env: process.env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3000,
  });
  const text = await new Response(child.stdout).text();
  if (await child.exited !== 0 || text.length > 1024 * 1024 || !text.endsWith("\n")) return null;
  return text.slice(0, -1).split("\nf");
}

// Darwin's lsof leaves the lock field blank even for flock(LOCK_EX). Only an exclusive
// lock refuses a nonblocking shared open. Never take or wait for an exclusive lock.
function darwinExclusive(path: string): boolean {
  const O_SHLOCK = 0x10;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_SHLOCK);
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EAGAIN";
  }
  closeSync(fd);
  return false;
}

export async function darwinLocks(pid: number, list = lsof): Promise<string[] | null> {
  const [owner, ...records] = await list(["-a", "-p", String(pid)]) ?? [];
  if (owner !== `p${pid}` || !records.length || records.length > 4096) return null;
  const paths: string[] = [];
  for (const record of records) {
    const [fd, ...fields] = record.split("\n");
    if (!fd || !/^\d+$/.test(fd)) continue;
    const name = fields.find(field => field.startsWith("n"))?.slice(1);
    if (!name && fields.includes("tNPOLICY")) continue;
    if (!name) return null;
    if (!presence(name)) continue;
    const file = statSync(name, { bigint: true });
    const device = fields.find(field => field.startsWith("D"))?.slice(1);
    if (!file.isFile() || file.nlink !== 1n || !device || file.dev !== BigInt(device)
      || !fields.includes(`i${file.ino}`) || !darwinExclusive(name)) return null;
    // An opener beside the actual owner is ambiguous. Ask about this inode without
    // the pid filter, bracketed by exclusive probes. A second user adds a record.
    const users = await list(["--", name]);
    if (users?.length !== 2 || users[0] !== owner || users[1] !== record || !darwinExclusive(name)) return null;
    paths.push(name);
  }
  return paths;
}
